/**
 * Sending e-Invoices to LHDN MyInvois and following them until LHDN has decided.
 *
 *  submit   ready (or corrected invalid) documents → UBL JSON stamped with the current UTC date and time →
 *           SHA-256 and base64 → one submission per 100 documents. The exact bytes sent and their hash are kept
 *           on the document, so what LHDN holds can always be shown. Accepted documents become "submitted";
 *           ones LHDN refuses at once become "invalid" with LHDN's reason, ready to correct.
 *  refresh  LHDN validates asynchronously: the submission is polled (by the worker every two minutes, or from the
 *           document page) until each document is valid or invalid. A valid document gets its long ID, from
 *           which the validation link and QR code are made. Valid documents are checked again within the
 *           72-hour window for a buyer's rejection request or a cancellation made in the MyInvois portal.
 *  cancel   within 72 hours of validation, with a reason (Finance Manager, Director or Super Administrator).
 *
 * Every attempt is kept in einvoice_attempts, and every action is audited.
 */
import { and, asc, eq, inArray, isNotNull, lt, or, sql, isNull } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { audit } from "@/lib/audit";
import { sha256 } from "@/lib/crypto";
import { DomainError } from "@/lib/errors";
import { getCredentials } from "@/lib/integrations/credentials";
import { MyInvoisClient, MyInvoisError, SUBMISSION_LIMITS, validationErrors, type DocumentSummary, type MyInvoisEnvironment } from "@/lib/integrations/myinvois/client";
import { logger } from "@/lib/logger";
import { getSettings } from "@/lib/settings";
import { documentSchema } from "@/lib/einvoice/model";
import { issueStamp, serialiseUbl, toUbl } from "@/lib/einvoice/ubl";
import { hasErrors, validateDocument, type Issue } from "@/lib/einvoice/validate";

export class SubmissionError extends DomainError {}

/** LHDN allows cancellation within 72 hours of validation. */
export const CANCEL_WINDOW_HOURS = 72;
const SUBMITTABLE = new Set(["ready", "invalid"]);

type Doc = typeof schema.einvoiceDocuments.$inferSelect;

export async function myinvoisClient(environment: MyInvoisEnvironment) {
  const creds = await getCredentials(environment === "sandbox" ? "myinvois_sandbox" : "myinvois_production");
  if (!creds) throw new SubmissionError(`Enter the MyInvois ${environment} client ID and secret in Settings → Integrations first`);
  return new MyInvoisClient(environment, creds);
}

const lhdnMessage = (err: unknown) => {
  const e = err as { error?: string; errorCode?: string; details?: unknown; innerError?: unknown[] } | null;
  if (!e || typeof e !== "object") return String(err ?? "Rejected");
  const inner = Array.isArray(e.innerError) ? (e.innerError as { error?: string; propertyPath?: string }[]).map((i) => [i.propertyPath, i.error].filter(Boolean).join(": ")).filter(Boolean) : [];
  return [e.errorCode, e.error].filter(Boolean).join(": ") + (inner.length ? ` (${inner.join("; ")})` : "") || "Rejected";
};

/** Builds what is sent for each document; refuses the whole request if any document cannot be sent. */
function prepareForSubmission(rows: Doc[], environment: MyInvoisEnvironment, originals: Map<string, Doc>, now: Date) {
  const stamp = issueStamp(now);
  return rows.map((row) => {
    const code = row.codeNumber ?? row.id;
    if (!SUBMITTABLE.has(row.status)) throw new SubmissionError(`${code} is ${row.status}; only a ready document, or an invalid one that has been corrected, can be submitted`);
    const parsed = documentSchema.safeParse(row.payload);
    if (!parsed.success) throw new SubmissionError(`${code} was prepared in the earlier format; prepare it again`);
    const doc = parsed.data;
    const issues = validateDocument(doc);
    if (hasErrors(issues)) throw new SubmissionError(`${code} has errors to fix first: ${issues.find((i) => i.level === "error")!.message}`);
    if (hasErrors(((row.issues as Issue[]) ?? []).filter((i) => i.field !== "lhdn"))) throw new SubmissionError(`${code} has errors to fix first`);
    if (doc.version !== "1.0") throw new SubmissionError(`${code} is version ${doc.version}, which needs a digital signature; the ERP submits version 1.0 until the company's signing certificate is set up`);
    if (row.originalDocumentId) {
      const o = originals.get(row.originalDocumentId);
      if (!o || o.status !== "valid" || o.environment !== environment) throw new SubmissionError(`${code} refers to ${o?.codeNumber ?? "an e-Invoice"}, which is not valid in the ${environment}`);
    }
    const json = serialiseUbl(toUbl(doc, stamp));
    const bytes = Buffer.from(json, "utf8");
    if (bytes.length > SUBMISSION_LIMITS.documentBytes) throw new SubmissionError(`${code} is ${Math.ceil(bytes.length / 1024)} KB; LHDN accepts at most 300 KB per document`);
    return { row, json, hash: sha256(bytes), base64: bytes.toString("base64"), issuedAt: new Date(`${stamp.date}T${stamp.time}`) };
  });
}

/** Splits into submissions of at most 100 documents and 5 MB. */
function batches<T extends { base64: string }>(items: T[]) {
  const out: T[][] = [];
  let cur: T[] = [];
  let size = 0;
  for (const it of items) {
    const n = it.base64.length + 200;
    if (cur.length && (cur.length >= SUBMISSION_LIMITS.documents || size + n > SUBMISSION_LIMITS.totalBytes - 4096)) {
      out.push(cur);
      cur = [];
      size = 0;
    }
    cur.push(it);
    size += n;
  }
  if (cur.length) out.push(cur);
  return out;
}

export async function submitEinvoices(userId: string, ids: string[]) {
  if (!ids.length) throw new SubmissionError("Choose the documents to submit");
  const { environment } = await getSettings("einvoice");
  const rows = await db().select().from(schema.einvoiceDocuments).where(inArray(schema.einvoiceDocuments.id, ids)).orderBy(asc(schema.einvoiceDocuments.createdAt));
  if (rows.length !== new Set(ids).size) throw new SubmissionError("Some documents were not found");
  const originalIds = rows.map((r) => r.originalDocumentId).filter((x): x is string => !!x);
  const originals = new Map((originalIds.length ? await db().select().from(schema.einvoiceDocuments).where(inArray(schema.einvoiceDocuments.id, originalIds)) : []).map((o) => [o.id, o]));
  const client = await myinvoisClient(environment);
  const prepared = prepareForSubmission(rows, environment, originals, new Date());

  const results: { submissionId: string; submissionUid: string | null; accepted: number; rejected: number }[] = [];
  for (const batch of batches(prepared)) {
    // Recorded before sending, with each document's hash, so a submission whose reply is lost can be traced.
    const [sub] = await db()
      .insert(schema.einvoiceSubmissions)
      .values({ environment, documentCount: batch.length, submittedBy: userId, response: { sent: batch.map((b) => ({ id: b.row.id, codeNumber: b.row.codeNumber, hash: b.hash })) } })
      .returning();
    let result;
    try {
      result = await client.submit(batch.map((b) => ({ format: "JSON" as const, document: b.base64, documentHash: b.hash, codeNumber: b.row.codeNumber! })));
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      await db().update(schema.einvoiceSubmissions).set({ status: "failed", error: message, response: { sent: (sub.response as { sent: unknown }).sent, error: err instanceof MyInvoisError ? err.details : null } }).where(eq(schema.einvoiceSubmissions.id, sub.id));
      await audit({ userId, action: "einvoice.submit_failed", entityType: "einvoice_submission", entityId: sub.id, summary: `${environment}: ${message}` });
      const wait = err instanceof MyInvoisError && err.code === "DuplicateSubmission" ? ` LHDN saw the same submission in the last 10 minutes${err.retryAfterSeconds ? `; try again in ${err.retryAfterSeconds} seconds` : ""}.` : "";
      throw new SubmissionError(`MyInvois did not accept the submission: ${message}.${wait}${results.length ? ` ${results.length} earlier batch(es) were submitted.` : ""}`);
    }
    const now = new Date();
    await db().transaction(async (tx) => {
      await tx
        .update(schema.einvoiceSubmissions)
        .set({ submissionUid: result.submissionUid, status: result.acceptedDocuments.length ? "in_progress" : "invalid", response: { sent: (sub.response as { sent: unknown }).sent, ...result } })
        .where(eq(schema.einvoiceSubmissions.id, sub.id));
      for (const b of batch) {
        const accepted = result.acceptedDocuments.find((a) => a.invoiceCodeNumber === b.row.codeNumber);
        const rejected = result.rejectedDocuments.find((r) => r.invoiceCodeNumber === b.row.codeNumber);
        const local = ((b.row.issues as Issue[]) ?? []).filter((i) => i.field !== "lhdn");
        if (accepted) {
          await tx
            .update(schema.einvoiceDocuments)
            .set({
              status: "submitted",
              environment,
              submittedDocument: b.json,
              documentHash: b.hash,
              issuedAt: b.issuedAt,
              submittedAt: now,
              submittedBy: userId,
              submissionUid: result.submissionUid,
              externalUuid: accepted.uuid,
              longId: null,
              validatedAt: null,
              issues: local,
              error: null,
              updatedAt: now,
            })
            .where(eq(schema.einvoiceDocuments.id, b.row.id));
          await tx.insert(schema.einvoiceAttempts).values({ documentId: b.row.id, submissionId: sub.id, environment, codeNumber: b.row.codeNumber!, documentHash: b.hash, externalUuid: accepted.uuid, status: "submitted" });
        } else {
          const message = rejected ? lhdnMessage(rejected.error) : "MyInvois did not list this document as accepted";
          await tx
            .update(schema.einvoiceDocuments)
            .set({ status: "invalid", environment, error: message, issues: [...local, { level: "error", field: "lhdn", message: `LHDN refused it: ${message}` }], updatedAt: now })
            .where(eq(schema.einvoiceDocuments.id, b.row.id));
          await tx.insert(schema.einvoiceAttempts).values({ documentId: b.row.id, submissionId: sub.id, environment, codeNumber: b.row.codeNumber!, documentHash: b.hash, status: "rejected", errors: rejected?.error ?? null });
        }
      }
    });
    await audit({
      userId,
      action: "einvoice.submit",
      entityType: "einvoice_submission",
      entityId: sub.id,
      summary: `${environment}: ${result.acceptedDocuments.length} accepted, ${result.rejectedDocuments.length} refused (${batch.map((b) => b.row.codeNumber).join(", ")})`,
    });
    results.push({ submissionId: sub.id, submissionUid: result.submissionUid, accepted: result.acceptedDocuments.length, rejected: batch.length - result.acceptedDocuments.length });
  }
  return { environment, submissions: results };
}

/** Applies what LHDN reports for one document. Returns true when its status changed. */
async function applySummary(doc: Doc, s: DocumentSummary, client: MyInvoisClient, submissionId: string | null) {
  const status = s.status?.toLowerCase();
  const now = new Date();
  if (status === "valid") {
    const rejection = !!s.rejectRequestDateTime;
    const next = rejection ? "rejection_requested" : "valid";
    if (doc.status === next && doc.longId === (s.longId ?? doc.longId)) return false;
    await db()
      .update(schema.einvoiceDocuments)
      .set({
        status: next,
        longId: s.longId ?? doc.longId,
        validatedAt: s.dateTimeValidated ? new Date(s.dateTimeValidated) : (doc.validatedAt ?? now),
        statusReason: rejection ? (s.documentStatusReason ?? "Buyer asked to reject") : doc.statusReason,
        error: null,
        updatedAt: now,
      })
      .where(eq(schema.einvoiceDocuments.id, doc.id));
    await setAttempt(doc, submissionId, "valid");
    return true;
  }
  if (status === "invalid") {
    if (doc.status === "invalid") return false;
    const details = await client.getDocumentDetails(s.uuid).catch(() => null);
    const errors = validationErrors(details);
    const local = ((doc.issues as Issue[]) ?? []).filter((i) => i.field !== "lhdn");
    await db()
      .update(schema.einvoiceDocuments)
      .set({
        status: "invalid",
        error: errors[0]?.message ?? "LHDN found the document invalid",
        issues: [...local, ...(errors.length ? errors : [{ field: "lhdn", message: "LHDN found the document invalid" }]).map((e) => ({ level: "error" as const, field: "lhdn", message: `${e.field}: ${e.message}` }))],
        updatedAt: now,
      })
      .where(eq(schema.einvoiceDocuments.id, doc.id));
    await setAttempt(doc, submissionId, "invalid", errors);
    return true;
  }
  if (status === "cancelled") {
    if (doc.status === "cancelled") return false;
    await db()
      .update(schema.einvoiceDocuments)
      .set({ status: "cancelled", cancelledAt: s.cancelDateTime ? new Date(s.cancelDateTime) : now, statusReason: s.documentStatusReason ?? doc.statusReason, updatedAt: now })
      .where(eq(schema.einvoiceDocuments.id, doc.id));
    await setAttempt(doc, submissionId, "cancelled");
    return true;
  }
  return false;
}

async function setAttempt(doc: Doc, submissionId: string | null, status: "valid" | "invalid" | "cancelled", errors?: unknown) {
  const where = submissionId
    ? and(eq(schema.einvoiceAttempts.documentId, doc.id), eq(schema.einvoiceAttempts.submissionId, submissionId))
    : and(eq(schema.einvoiceAttempts.documentId, doc.id), eq(schema.einvoiceAttempts.externalUuid, doc.externalUuid ?? ""));
  await db().update(schema.einvoiceAttempts).set({ status, ...(errors === undefined ? {} : { errors }), updatedAt: new Date() }).where(where);
}

const SUBMISSION_STATUS: Record<string, "in_progress" | "valid" | "partially_valid" | "invalid"> = {
  "in progress": "in_progress",
  valid: "valid",
  "partially valid": "partially_valid",
  invalid: "invalid",
};

/** Asks LHDN how a submission's documents were validated and records the result. */
export async function refreshSubmission(submissionId: string) {
  const [sub] = await db().select().from(schema.einvoiceSubmissions).where(eq(schema.einvoiceSubmissions.id, submissionId)).limit(1);
  if (!sub?.submissionUid) throw new SubmissionError("Submission not found or not accepted by MyInvois");
  const client = await myinvoisClient(sub.environment);
  const res = await client.getSubmission(sub.submissionUid);
  const docs = await db().select().from(schema.einvoiceDocuments).where(eq(schema.einvoiceDocuments.submissionUid, sub.submissionUid));
  let changed = 0;
  for (const s of res.documentSummary ?? []) {
    const doc = docs.find((d) => d.externalUuid === s.uuid);
    if (doc && (await applySummary(doc, s, client, sub.id))) changed++;
  }
  await db()
    .update(schema.einvoiceSubmissions)
    .set({ status: SUBMISSION_STATUS[res.overallStatus?.toLowerCase()] ?? sub.status, lastCheckedAt: new Date() })
    .where(eq(schema.einvoiceSubmissions.id, sub.id));
  return { overallStatus: res.overallStatus, changed };
}

/** Asks LHDN for one document's current status (validation, cancellation or a buyer's rejection request). */
export async function refreshDocument(userId: string | null, id: string) {
  const [doc] = await db().select().from(schema.einvoiceDocuments).where(eq(schema.einvoiceDocuments.id, id)).limit(1);
  if (!doc) throw new SubmissionError("e-Invoice not found");
  if (!doc.externalUuid || !doc.environment) throw new SubmissionError("This document has not been accepted by MyInvois");
  const client = await myinvoisClient(doc.environment);
  const details = await client.getDocumentDetails(doc.externalUuid);
  const [sub] = doc.submissionUid ? await db().select({ id: schema.einvoiceSubmissions.id }).from(schema.einvoiceSubmissions).where(eq(schema.einvoiceSubmissions.submissionUid, doc.submissionUid)).limit(1) : [];
  const changed = await applySummary(doc, details, client, sub?.id ?? null);
  if (userId) await audit({ userId, action: "einvoice.check", entityType: "einvoice_document", entityId: id, summary: `${doc.codeNumber}: LHDN status ${details.status}` });
  return { status: details.status, changed };
}

/** Cancels a valid e-Invoice in MyInvois, within 72 hours of validation. */
export async function cancelEinvoice(userId: string, id: string, reason: string) {
  const text = reason.trim();
  if (text.length < 5) throw new SubmissionError("Give the reason for cancelling, as it will appear in MyInvois");
  if (text.length > 300) throw new SubmissionError("The reason can be at most 300 characters");
  const [doc] = await db().select().from(schema.einvoiceDocuments).where(eq(schema.einvoiceDocuments.id, id)).limit(1);
  if (!doc) throw new SubmissionError("e-Invoice not found");
  if (!["valid", "rejection_requested"].includes(doc.status) || !doc.externalUuid || !doc.environment) throw new SubmissionError(`Only a valid e-Invoice can be cancelled; this one is ${doc.status}`);
  if (doc.validatedAt && Date.now() - doc.validatedAt.getTime() > CANCEL_WINDOW_HOURS * 3600_000) {
    throw new SubmissionError("The 72-hour cancellation period has passed. Issue a credit or refund note instead.");
  }
  const client = await myinvoisClient(doc.environment);
  try {
    await client.cancel(doc.externalUuid, text);
  } catch (err) {
    const code = err instanceof MyInvoisError ? err.code : null;
    const hint =
      code === "OperationPeriodOver"
        ? " The cancellation period has passed; issue a credit or refund note instead."
        : code === "ActiveReferencingDocuments"
          ? " A note refers to this e-Invoice; cancel the note first."
          : "";
    throw new SubmissionError(`MyInvois did not cancel it: ${err instanceof Error ? err.message : String(err)}.${hint}`);
  }
  const now = new Date();
  await db().update(schema.einvoiceDocuments).set({ status: "cancelled", cancelledAt: now, statusReason: text, updatedAt: now }).where(eq(schema.einvoiceDocuments.id, id));
  await setAttempt(doc, null, "cancelled");
  await audit({ userId, action: "einvoice.cancel", entityType: "einvoice_document", entityId: id, summary: `${doc.codeNumber} cancelled in ${doc.environment}: ${text}` });
}

/**
 * The worker's poll: submissions still being validated, then valid documents inside the 72-hour window (a
 * buyer may ask to reject, or someone may cancel in the MyInvois portal). Errors are logged, not thrown, so one
 * bad answer does not stop the rest.
 */
export async function pollEinvoices(opts: { documents?: boolean } = {}) {
  const cutoff = new Date(Date.now() - 60_000);
  const subs = await db()
    .select({ id: schema.einvoiceSubmissions.id })
    .from(schema.einvoiceSubmissions)
    .where(and(eq(schema.einvoiceSubmissions.status, "in_progress"), isNotNull(schema.einvoiceSubmissions.submissionUid), or(isNull(schema.einvoiceSubmissions.lastCheckedAt), lt(schema.einvoiceSubmissions.lastCheckedAt, cutoff))))
    .limit(50);
  let checked = 0;
  for (const s of subs) {
    try {
      await refreshSubmission(s.id);
      checked++;
    } catch (err) {
      logger.warn("einvoice.poll_submission_failed", { submissionId: s.id, error: err instanceof Error ? err.message : String(err) });
    }
  }
  if (opts.documents) {
    const recent = await db()
      .select({ id: schema.einvoiceDocuments.id })
      .from(schema.einvoiceDocuments)
      .where(
        and(
          inArray(schema.einvoiceDocuments.status, ["valid", "rejection_requested"]),
          isNotNull(schema.einvoiceDocuments.externalUuid),
          sql`${schema.einvoiceDocuments.validatedAt} > now() - interval '73 hours'`,
        ),
      )
      .limit(100);
    for (const d of recent) {
      try {
        await refreshDocument(null, d.id);
        checked++;
      } catch (err) {
        logger.warn("einvoice.poll_document_failed", { documentId: d.id, error: err instanceof Error ? err.message : String(err) });
      }
    }
  }
  return { checked };
}
