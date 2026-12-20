# Backup and restore

All ERP data is in PostgreSQL: orders, stock, purchasing, the ledger, payroll, settings and encrypted
integration credentials. Nothing is stored on disk outside the database. A database backup is therefore a
complete backup, except for the secrets in `.env.production`. Keep those in a password manager.

## What runs automatically

The `ops` container (`scripts/ops/backup-loop.sh`) does this:

1. **Every day at `BACKUP_TIMES`** (default `02:30`, Malaysian time) it runs `backup.sh`:
   - records the row count of every table in a `.manifest.json`;
   - dumps the whole database (business data, job queue, migration history) with `pg_dump`;
   - encrypts the dump with AES-256-GCM, using a key derived from `BACKUP_PASSPHRASE` (scrypt);
   - checks that the encrypted file decrypts, then moves it into place as `janmayen-<UTC time>.dump.enc`.
     A failed run leaves no partial file;
   - copies the backup to `BACKUP_OFFSITE_DIR` if one is set;
   - deletes backups older than `BACKUP_RETENTION_DAYS` (default 35). The newest backup is always kept.
2. **On `DRILL_DAY_OF_MONTH`** (default the 1st; `0` turns it off), after that day's backup, it runs
   `restore-drill.sh`. If that day is missed, the drill runs after the next backup, once per month:
   - restores the newest backup into a scratch database;
   - checks that every journal entry balances, that the trial balance balances, and that receivables, payables
     and inventory each agree with the ledger;
   - compares every table's row count with the manifest;
   - writes a report to `backups/drills/` ending in `RESULT: PASS` or `RESULT: FAIL`, then drops the scratch
     database.

Look for `BACKUP FAILED` or `RESTORE DRILL FAILED` in `docker compose logs ops`. Read the latest drill report
each month.

### How much can be lost

With one backup a day, up to 24 hours of work can be lost. To narrow that, add more times, for example
`BACKUP_TIMES=02:30,13:30,19:30`. Continuous archiving (WAL / point-in-time recovery) is not set up. It is the
recommended next step if losing even a few hours of entries is unacceptable.

## Keep a copy off the server

Backups in `./backups` are lost if the server is lost. Use one of these:

- Mount a cloud-synced or network folder into the `ops` container and set `BACKUP_OFFSITE_DIR` to it.
- Or sync `./backups` from the host on a schedule with your own tool (for example `rclone` to Google Drive,
  S3 or Backblaze). The files are already encrypted.

Test the off-site copy now and then: download one backup and run a drill on it (below).

## Manual backup

```bash
docker compose --env-file .env.production run --rm --no-deps ops bash scripts/ops/backup.sh
```

## Manual restore drill

```bash
docker compose --env-file .env.production run --rm --no-deps ops bash scripts/ops/restore-drill.sh
# or a specific file:
docker compose --env-file .env.production run --rm --no-deps -e BACKUP_FILE=/backups/<file>.dump.enc \
  ops bash scripts/ops/restore-drill.sh
```

## Recovering after losing the server or the database

You need the backup file, the same `.env.production` (with the same passwords, `APP_ENCRYPTION_KEY` and
`BACKUP_PASSPHRASE`), and a server prepared as in the [deployment guide](deployment.md).

1. Put the backup file in `./backups` on the new server.
2. Start **only** the database. On first start it creates the empty database and its logins:
   ```bash
   docker compose --env-file .env.production up -d db
   docker compose --env-file .env.production ps db      # wait until it shows "healthy"
   ```
3. Restore. The script refuses a database that already has tables, so nothing can be overwritten:
   ```bash
   docker compose --env-file .env.production run --rm --no-deps ops \
     sh -c 'bash scripts/ops/restore.sh /backups/<file>.dump.enc "$BACKUP_DATABASE_URL"'
   ```
   The restore also grants the app login its privileges again. Backups contain no logins or grants.
4. Check the restored books, then start everything:
   ```bash
   docker compose --env-file .env.production run --rm --no-deps ops \
     sh -c 'DATABASE_URL="$BACKUP_DATABASE_URL" node dist/scripts/verify.mjs'
   docker compose --env-file .env.production --profile https up -d
   ```
5. In the app, run a Shopify sync. Anything entered after the backup was taken must be entered again.

If `APP_ENCRYPTION_KEY` is different from the one used when the backup was taken, the data restores, but the
saved Shopify, Buffer, AI and email credentials cannot be decrypted. Enter them again under **Settings →
Integrations**.

To look at an old backup without touching the live system, restore it into a new, empty database on the same
server (`CREATE DATABASE janmayen_inspect OWNER janmayen_owner;` as the owner login) and point `restore.sh` at that
database's URL. Drop it when finished.

## Verified

These scripts were tested against PostgreSQL 16, both from a shell and inside the `ops` container:

- **Backup and drill:** a backup and drill of a database holding the Phase 0 test ledger (29 entries,
  RM 25,911 each side). The drill passed, every reconciliation was nil, and all 81 tables matched the manifest.
- **Recovery:** a restore into a newly initialised database, with the app login's privileges re-applied and
  checked.
- **Refusals:** a restore into a database that already has tables was refused. A drill run with the wrong
  passphrase failed and wrote `RESULT: FAIL`. A backup file with one changed byte was rejected.
- **Schedule:** backup-only, and backup followed by the drill, both fired at their scheduled times.

## Files

| File                          | Purpose                                                            |
|-------------------------------|--------------------------------------------------------------------|
| `scripts/ops/backup.sh`       | One encrypted backup and its manifest                              |
| `scripts/ops/restore.sh`      | Restore one backup into an empty database                          |
| `scripts/ops/restore-drill.sh`| Restore into a scratch database, verify, report, drop              |
| `scripts/ops/backup-loop.sh`  | The schedule the `ops` container runs                              |
| `scripts/ops/crypt.mjs`       | Encryption: `encrypt`, `decrypt`, `check` (reads stdin, writes stdout) |
| `src/lib/db/verify.ts`        | The book checks used by the drill (`npm run db:verify` locally)   |
