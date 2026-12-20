#!/usr/bin/env node
/**
 * Encrypts and decrypts ERP backups with a passphrase (BACKUP_PASSPHRASE). No dependencies beyond Node.
 *
 *   node crypt.mjs encrypt  < plain  > file.enc      (streams; any size)
 *   node crypt.mjs decrypt  file.enc > plain          (fails if the file was altered or the passphrase is wrong)
 *   node crypt.mjs check    file.enc                  (decrypts to nowhere: proves the file is intact and readable)
 *
 * Format: "JMBK1\n" | salt (16) | iv (12) | AES-256-GCM ciphertext | tag (16). The key comes from the
 * passphrase through scrypt (N=2^15, r=8, p=1). GCM authenticates the whole file, so corruption or tampering
 * is detected, not restored silently. Keep the passphrase somewhere other than the server: without it the
 * backups cannot be read.
 */
import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from "node:crypto";
import { createReadStream, openSync, readSync, closeSync, statSync } from "node:fs";
import { pipeline } from "node:stream/promises";
import { Writable } from "node:stream";

const MAGIC = Buffer.from("JMBK1\n");
const SALT = 16;
const IV = 12;
const TAG = 16;
const HEADER = MAGIC.length + SALT + IV;

function key(salt) {
  const pass = process.env.BACKUP_PASSPHRASE ?? "";
  if (pass.length < 16) fail("Set BACKUP_PASSPHRASE (at least 16 characters)");
  return scryptSync(pass, salt, 32, { N: 2 ** 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
}

function fail(msg) {
  process.stderr.write(`[crypt] ${msg}\n`);
  process.exit(1);
}

async function encrypt() {
  const salt = randomBytes(SALT);
  const iv = randomBytes(IV);
  const cipher = createCipheriv("aes-256-gcm", key(salt), iv);
  process.stdout.write(Buffer.concat([MAGIC, salt, iv]));
  await pipeline(process.stdin, cipher, new Writable({ write: (chunk, _e, cb) => (process.stdout.write(chunk) ? cb() : process.stdout.once("drain", cb)) }));
  process.stdout.write(cipher.getAuthTag());
}

async function decrypt(file, sink) {
  const size = statSync(file).size;
  if (size < HEADER + TAG) fail(`${file} is too small to be a backup`);
  const fd = openSync(file, "r");
  const head = Buffer.alloc(HEADER);
  readSync(fd, head, 0, HEADER, 0);
  const tag = Buffer.alloc(TAG);
  readSync(fd, tag, 0, TAG, size - TAG);
  closeSync(fd);
  if (!head.subarray(0, MAGIC.length).equals(MAGIC)) fail(`${file} is not an ERP backup (wrong header)`);
  const salt = head.subarray(MAGIC.length, MAGIC.length + SALT);
  const iv = head.subarray(MAGIC.length + SALT, HEADER);
  const decipher = createDecipheriv("aes-256-gcm", key(salt), iv);
  decipher.setAuthTag(tag);
  try {
    await pipeline(createReadStream(file, { start: HEADER, end: size - TAG - 1 }), decipher, sink);
  } catch {
    fail(`${file} could not be decrypted: the passphrase is wrong or the file is damaged`);
  }
}

const [cmd, file] = process.argv.slice(2);
if (cmd === "encrypt") await encrypt();
else if (cmd === "decrypt" && file) await decrypt(file, new Writable({ write: (chunk, _e, cb) => (process.stdout.write(chunk) ? cb() : process.stdout.once("drain", cb)) }));
else if (cmd === "check" && file) await decrypt(file, new Writable({ write: (_c, _e, cb) => cb() }));
else fail("usage: crypt.mjs encrypt < in > out | decrypt FILE > out | check FILE");
