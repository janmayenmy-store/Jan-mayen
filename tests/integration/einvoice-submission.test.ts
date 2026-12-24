/**
 * Submitting e-Invoices to MyInvois (Phase 4 P4d), against a fake MyInvois that answers as the SDK documents:
 * login → submit (202, accepted and rejected documents) → get submission (in progress → valid / invalid) →
 * document details (validation steps) → cancel. Nothing here reaches LHDN.
 */
import { createHash } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { closeDb, db, schema } from "@/lib/db";
import { GENERAL_TIN } from "@/lib/einvoice/codes";
import { computeTotals, documentSchema, makeLine, partySchema, type EinvoiceDocument } from "@/lib/einvoice/model";
import { einvoicePdf } from "@/lib/einvoice/pdf";
import { saveCredentials } from "@/lib/integrations/credentials";
import { MyInvoisClient, setMyInvoisTestTarget, validationLink } from "@/lib/integrations/myinvois/client";
import { saveSettings } from "@/lib/settings";
import { cancelEinvoice, pollEinvoices, refreshDocument, refreshSubmission, submitEinvoices } from "@/lib/services/einvoice-submission";
import { resetDatabase } from "../helpers/db";

const supplier = partySchema.parse({
  name: "JAN MAYEN WORKS PLT",
  tin: "PL12345678090",
  idType: "BRN",
  idNumber: "202404001234",
  sstNo: "NA",
  email: "accounts@janmayen.test",
  phone: "+60312345678",
  msicCode: "47711",
  businessActivity: "Retail sale of articles of clothing, articles of fur and clothing accessories",
  address: { line0: "1 Jalan Contoh", postcode: "63000", city: "Cyberjaya", state: "10", country: "MYS" },
});
const publicBuyer = partySchema.parse({ name: "General Public", tin: GENERAL_TIN.generalPublic, idType: "BRN", idNumber: "NA", phone: "NA", address: { line0: "NA", state: "17", country: "MYS" } });

const docOf = (codeNumber: string, sen: number, over: Partial<EinvoiceDocument> = {}): EinvoiceDocument =>
  documentSchema.parse({
    kind: "invoice",
    codeNumber,
    billingPeriod: { start: "2026-10-01", end: "2026-10-31", frequency: "Monthly" },
    supplier,
    buyer: publicBuyer,
    lines: [makeLine({ classifications: ["004"], description: "Receipt #9001", quantity: 1, subtotalSen: sen, taxType: "06" })],
    ...over,
  });

let userId: string;
async function insertReady(doc: EinvoiceDocument, extra: Partial<typeof schema.einvoiceDocuments.$inferInsert> = {}) {
  const [row] = await db()
    .insert(schema.einvoiceDocuments)
    .values({
      documentType: doc.kind,
      isConsolidated: true,
      sourceType: "month",
      sourceId: doc.codeNumber,
      codeNumber: doc.codeNumber,
      payload: doc,
      issues: [],
      currency: doc.currency,
      totalPayable: (computeTotals(doc).payableSen / 100).toFixed(2),
      status: "ready",
      createdBy: userId,
      ...extra,
    })
    .returning();
  return row;
}
const reload = async (id: string) => (await db().select().from(schema.einvoiceDocuments).where(eq(schema.einvoiceDocuments.id, id)))[0];

/** A fake MyInvois: records every call and answers from the state the test sets. */
type Call = { method: string; path: string; headers: Record<string, string>; body: string };
const fake = {
  calls: [] as Call[],
  logins: 0,
  rejectCodes: new Set<string>(),
  /** uuid → status MyInvois reports next; omitted → "Submitted" (still validating). */
  status: new Map<string, { status: string; reason?: string; rejectRequestDateTime?: string }>(),
  submissions: new Map<string, { uuid: string; codeNumber: string }[]>(),
  cancelError: null as null | { status: number; code: string },
  submitError: null as null | { status: number; body: unknown; retryAfter?: string },
  reset() {
    this.calls = [];
    this.logins = 0;
    this.rejectCodes.clear();
    this.status.clear();
    this.cancelError = null;
    this.submitError = null;
  },
};
let seq = 0;
const json = (status: number, body: unknown, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...headers } });

async function fakeFetch(url: string, init: RequestInit): Promise<Response> {
  const u = new URL(url);
  const headers = Object.fromEntries(Object.entries((init.headers ?? {}) as Record<string, string>).map(([k, v]) => [k.toLowerCase(), v]));
  const body = typeof init.body === "string" ? init.body : "";
  fake.calls.push({ method: init.method ?? "GET", path: u.pathname + u.search, headers, body });
  if (u.pathname === "/connect/token") {
    const form = new URLSearchParams(body);
    if (form.get("client_secret") !== "s3cret-sandbox") return json(400, { error: "invalid_client", error_description: "Invalid client credentials" });
    expect(form.get("grant_type")).toBe("client_credentials");
    expect(form.get("scope")).toBe("InvoicingAPI");
    fake.logins++;
    return json(200, { access_token: `tok-${fake.logins}`, token_type: "Bearer", expires_in: 3600, scope: "InvoicingAPI" });
  }
  if (!headers.authorization?.startsWith("Bearer tok-")) return json(401, {});
  if (u.pathname === "/api/v1.0/documentsubmissions" && init.method === "POST") {
    if (fake.submitError) return json(fake.submitError.status, fake.submitError.body, fake.submitError.retryAfter ? { "Retry-After": fake.submitError.retryAfter } : {});
    const { documents } = JSON.parse(body) as { documents: { format: string; document: string; documentHash: string; codeNumber: string }[] };
    const uid = `SUB${++seq}`;
    const accepted: { uuid: string; invoiceCodeNumber: string }[] = [];
    const rejected: { invoiceCodeNumber: string; error: unknown }[] = [];
    for (const d of documents) {
      const bytes = Buffer.from(d.document, "base64");
      expect(d.format).toBe("JSON");
      expect(d.documentHash).toBe(createHash("sha256").update(bytes).digest("hex"));
      expect(JSON.parse(bytes.toString("utf8")).Invoice[0].ID[0]._).toBe(d.codeNumber);
      if (fake.rejectCodes.has(d.codeNumber)) rejected.push({ invoiceCodeNumber: d.codeNumber, error: { errorCode: "DuplicateSubmission", error: "Document with the same internal ID was already submitted", innerError: [] } });
      else accepted.push({ uuid: `UUID${seq}${d.codeNumber.replace(/\W/g, "")}`, invoiceCodeNumber: d.codeNumber });
    }
    fake.submissions.set(uid, accepted.map((a) => ({ uuid: a.uuid, codeNumber: a.invoiceCodeNumber })));
    return json(202, { submissionUid: accepted.length ? uid : null, acceptedDocuments: accepted, rejectedDocuments: rejected });
  }
  const sub = u.pathname.match(/^\/api\/v1\.0\/documentsubmissions\/([^/]+)$/);
  if (sub) {
    const docs = fake.submissions.get(sub[1]) ?? [];
    const summary = docs.map((d) => summaryOf(d.uuid, d.codeNumber, sub[1]));
    const statuses = summary.map((s) => s.status);
    const overall = statuses.includes("Submitted") ? "in progress" : statuses.every((s) => s === "Valid") ? "valid" : statuses.every((s) => s === "Invalid") ? "invalid" : "partially valid";
    return json(200, { submissionUid: sub[1], documentCount: docs.length, dateTimeReceived: "2026-12-24T02:00:00Z", overallStatus: overall, documentSummary: summary });
  }
  const det = u.pathname.match(/^\/api\/v1\.0\/documents\/([^/]+)\/details$/);
  if (det) {
    const entry = [...fake.submissions.entries()].flatMap(([uid, ds]) => ds.map((d) => ({ ...d, uid }))).find((d) => d.uuid === det[1]);
    if (!entry) return json(404, { error: { errorCode: "NotFound", error: "Document not found" } });
    const s = summaryOf(entry.uuid, entry.codeNumber, entry.uid);
    return json(200, {
      ...s,
      validationResults:
        s.status === "Invalid"
          ? {
              status: "Invalid",
              validationSteps: [
                { status: "Valid", name: "Step01-Structure Validator" },
                { status: "Invalid", name: "Step03-Taxpayer Validator", error: { propertyPath: "Invoice.AccountingSupplierParty", errorCode: "CF321", error: "Supplier TIN does not match the ID", innerError: [] } },
              ],
            }
          : { status: s.status, validationSteps: [{ status: "Valid", name: "Step01-Structure Validator" }] },
    });
  }
  const cancel = u.pathname.match(/^\/api\/v1\.0\/documents\/state\/([^/]+)\/state$/);
  if (cancel && init.method === "PUT") {
    if (fake.cancelError) return json(fake.cancelError.status, { error: { errorCode: fake.cancelError.code, error: "Refused" } });
    const b = JSON.parse(body);
    expect(b.status).toBe("cancelled");
    fake.status.set(cancel[1], { status: "Cancelled", reason: b.reason });
    return json(200, { uuid: cancel[1], status: "Cancelled" });
  }
  const tin = u.pathname.match(/^\/api\/v1\.0\/taxpayer\/validate\/([^/]+)$/);
  if (tin) return tin[1] === "C2584563200" && u.searchParams.get("idType") === "BRN" ? new Response(null, { status: 200 }) : json(400, { error: { errorCode: "BadArgument" } });
  return json(404, { error: "not found" });
}

function summaryOf(uuid: string, codeNumber: string, submissionUid: string) {
  const s = fake.status.get(uuid) ?? { status: "Submitted" };
  return {
    uuid,
    submissionUid,
    longId: s.status === "Valid" || s.status === "Cancelled" ? `LONG-${uuid}` : "",
    internalId: codeNumber,
    typeName: "Invoice",
    typeVersionName: "1.0",
    dateTimeIssued: "2026-12-24T02:00:00Z",
    dateTimeReceived: "2026-12-24T02:00:01Z",
    dateTimeValidated: s.status === "Submitted" ? null : VALIDATED_AT,
    status: s.status,
    cancelDateTime: s.status === "Cancelled" ? "2026-12-24T05:00:00Z" : null,
    rejectRequestDateTime: s.rejectRequestDateTime ?? null,
    documentStatusReason: s.reason ?? null,
    totalPayableAmount: 1,
  };
}

/** LHDN's validation time: a few minutes ago, so the 72-hour cancellation window is open. */
const VALIDATED_AT = new Date(Math.floor((Date.now() - 5 * 60_000) / 1000) * 1000).toISOString().replace(".000Z", "Z");
const HOSTS = { api: "https://myinvois.fake", identity: "https://myinvois.fake", portal: "https://portal.myinvois.fake" };

beforeAll(async () => {
  await resetDatabase();
  [{ id: userId }] = await db().insert(schema.users).values({ email: "einv-fm@example.com", name: "Finance", role: "finance_manager", passwordHash: "x" }).returning();
  setMyInvoisTestTarget({ fetch: fakeFetch, hosts: { sandbox: HOSTS, production: HOSTS } });
});
beforeEach(() => fake.reset());
afterAll(async () => {
  setMyInvoisTestTarget(null);
  await closeDb();
});

describe("MyInvois credentials", () => {
  it("refuses to submit before the client ID and secret are saved", async () => {
    const row = await insertReady(docOf("CON-T0", 1000));
    await expect(submitEinvoices(userId, [row.id])).rejects.toThrow(/Settings → Integrations/);
    await db().delete(schema.einvoiceDocuments).where(eq(schema.einvoiceDocuments.id, row.id));
  });

  it("logs in once and reuses the token; a wrong secret gives LHDN's reason", async () => {
    await expect(new MyInvoisClient("sandbox", { clientId: "erp-client", clientSecret: "wrong" }).token()).rejects.toThrow(/Invalid client credentials/);
    const c = new MyInvoisClient("sandbox", { clientId: "erp-client", clientSecret: "s3cret-sandbox" });
    expect(await c.token()).toBe("tok-1");
    expect(await c.token()).toBe("tok-1");
    expect(fake.logins).toBe(1);
    expect(await c.validateTin("C2584563200", "BRN", "201901234567")).toBe(true);
    expect(await c.validateTin("C0000000000", "BRN", "1")).toBe(false);
    await saveCredentials("myinvois_sandbox", { clientId: "erp-client", clientSecret: "s3cret-sandbox" }, { environment: "sandbox", clientId: "erp-client" }, userId);
  });
});

describe("submission", () => {
  it("sends the UBL JSON in base64 with its SHA-256, keeps the exact bytes, then records LHDN's validation", async () => {
    const a = await insertReady(docOf("CON-T1", 22800));
    const b = await insertReady(docOf("CON-T2", 11000));
    fake.rejectCodes.add("CON-T2");
    const before = Date.now();
    const res = await submitEinvoices(userId, [a.id, b.id]);
    expect(res).toMatchObject({ environment: "sandbox", submissions: [{ accepted: 1, rejected: 1 }] });

    const submitCall = fake.calls.find((c) => c.path === "/api/v1.0/documentsubmissions")!;
    expect(submitCall.headers).toMatchObject({ "content-type": "application/json", accept: "application/json", "accept-language": "en" });
    const sent = (JSON.parse(submitCall.body).documents as { document: string; documentHash: string }[])[0];

    const docA = await reload(a.id);
    expect(docA).toMatchObject({ status: "submitted", environment: "sandbox", externalUuid: expect.stringMatching(/^UUID/), submissionUid: expect.stringMatching(/^SUB/), submittedBy: userId });
    expect(Buffer.from(sent.document, "base64").toString("utf8")).toBe(docA.submittedDocument);
    expect(docA.documentHash).toBe(sent.documentHash);
    // Issue date and time are the moment of submission, in UTC.
    const ubl = JSON.parse(docA.submittedDocument!);
    const issued = Date.parse(`${ubl.Invoice[0].IssueDate[0]._}T${ubl.Invoice[0].IssueTime[0]._}`);
    expect(Math.abs(issued - before)).toBeLessThan(5_000);
    expect(docA.issuedAt!.getTime()).toBe(issued);

    const docB = await reload(b.id);
    expect(docB.status).toBe("invalid");
    expect(docB.error).toMatch(/DuplicateSubmission/);
    expect((docB.issues as { field: string; message: string }[]).some((i) => i.field === "lhdn" && /LHDN refused it/.test(i.message))).toBe(true);

    // Still validating: nothing changes.
    const [sub] = await db().select().from(schema.einvoiceSubmissions).where(eq(schema.einvoiceSubmissions.submissionUid, docA.submissionUid!));
    expect(sub).toMatchObject({ status: "in_progress", documentCount: 2 });
    expect(await refreshSubmission(sub.id)).toMatchObject({ overallStatus: "in progress", changed: 0 });

    // LHDN validates it: the long ID gives the validation link printed as a QR code.
    fake.status.set(docA.externalUuid!, { status: "Valid" });
    await db().update(schema.einvoiceSubmissions).set({ lastCheckedAt: new Date(Date.now() - 120_000) }).where(eq(schema.einvoiceSubmissions.id, sub.id));
    expect(await pollEinvoices()).toMatchObject({ checked: 1 });
    const valid = await reload(a.id);
    expect(valid).toMatchObject({ status: "valid", longId: `LONG-${docA.externalUuid}` });
    expect(valid.validatedAt!.toISOString()).toBe(VALIDATED_AT.replace("Z", ".000Z"));
    expect(validationLink("sandbox", valid.externalUuid!, valid.longId!)).toBe(`https://preprod.myinvois.hasil.gov.my/${valid.externalUuid}/share/LONG-${valid.externalUuid}`);
    expect((await db().select().from(schema.einvoiceSubmissions).where(eq(schema.einvoiceSubmissions.id, sub.id)))[0].status).toBe("valid");
    const [attempt] = await db().select().from(schema.einvoiceAttempts).where(eq(schema.einvoiceAttempts.documentId, a.id));
    expect(attempt).toMatchObject({ status: "valid", documentHash: docA.documentHash, externalUuid: docA.externalUuid });

    const pdf = await einvoicePdf({ doc: docOf("CON-T1", 22800), status: "valid", externalUuid: valid.externalUuid, issuedAt: valid.issuedAt, validatedAt: valid.validatedAt, validationLink: "https://preprod.myinvois.hasil.gov.my/x/share/y" });
    expect(pdf.subarray(0, 5).toString()).toBe("%PDF-");
    expect(pdf.toString("latin1")).toMatch(/\/Subtype \/Image/);

    // The content LHDN holds cannot be changed in the ERP.
    await expect(db().update(schema.einvoiceDocuments).set({ submittedDocument: "{}" }).where(eq(schema.einvoiceDocuments.id, a.id))).rejects.toThrow();
  });

  it("records LHDN's validation errors on an invalid document, which can be corrected and sent again", async () => {
    const c = await insertReady(docOf("CON-T3", 5000));
    await submitEinvoices(userId, [c.id]);
    const sent = await reload(c.id);
    fake.status.set(sent.externalUuid!, { status: "Invalid" });
    const [sub] = await db().select().from(schema.einvoiceSubmissions).where(eq(schema.einvoiceSubmissions.submissionUid, sent.submissionUid!));
    expect(await refreshSubmission(sub.id)).toMatchObject({ overallStatus: "invalid", changed: 1 });
    const invalid = await reload(c.id);
    expect(invalid.status).toBe("invalid");
    expect(invalid.error).toMatch(/CF321: Supplier TIN does not match the ID/);
    expect((invalid.issues as { field: string; message: string }[]).map((i) => i.message)).toEqual(["Invoice.AccountingSupplierParty: CF321: Supplier TIN does not match the ID"]);

    // Sent again (after correcting): a new attempt, a new UUID, and the old LHDN errors cleared.
    await submitEinvoices(userId, [c.id]);
    const again = await reload(c.id);
    expect(again.status).toBe("submitted");
    expect(again.externalUuid).not.toBe(sent.externalUuid);
    expect(again.issues).toEqual([]);
    const attempts = await db().select().from(schema.einvoiceAttempts).where(eq(schema.einvoiceAttempts.documentId, c.id));
    expect(attempts.map((x) => x.status).sort()).toEqual(["invalid", "submitted"]);
  });

  it("refuses drafts, documents already in MyInvois, and a note whose original is not valid", async () => {
    const draft = await insertReady(docOf("CON-T4", 1000), { status: "draft" });
    await expect(submitEinvoices(userId, [draft.id])).rejects.toThrow(/only a ready document/);
    const [valid] = await db().select().from(schema.einvoiceDocuments).where(eq(schema.einvoiceDocuments.codeNumber, "CON-T1"));
    await expect(submitEinvoices(userId, [valid.id])).rejects.toThrow(/CON-T1 is valid/);
    const [original] = await db().select().from(schema.einvoiceDocuments).where(eq(schema.einvoiceDocuments.codeNumber, "CON-T3"));
    const note = await insertReady(
      docOf("CRN-T5", 1000, { kind: "refund_note", references: [{ uuid: original.externalUuid!, codeNumber: "CON-T3" }] }),
      { documentType: "refund_note", sourceType: "refund_month", originalDocumentId: original.id },
    );
    await expect(submitEinvoices(userId, [note.id])).rejects.toThrow(/refers to CON-T3, which is not valid/);
    expect(fake.calls.filter((c) => c.path === "/api/v1.0/documentsubmissions")).toHaveLength(0);
  });

  it("keeps a document ready when MyInvois refuses the whole submission, saying when to try again", async () => {
    const d = await insertReady(docOf("CON-T6", 1000));
    fake.submitError = { status: 422, body: { error: { errorCode: "DuplicateSubmission", error: "Duplicate submission" } }, retryAfter: "120" };
    await expect(submitEinvoices(userId, [d.id])).rejects.toThrow(/try again in 120 seconds/);
    expect((await reload(d.id)).status).toBe("ready");
    const subs = await db().select().from(schema.einvoiceSubmissions);
    expect(subs.find((s) => s.status === "failed")?.error).toMatch(/DuplicateSubmission/);
  });
});

describe("after validation", () => {
  it("notices a buyer's rejection request made in MyInvois", async () => {
    const [valid] = await db().select().from(schema.einvoiceDocuments).where(eq(schema.einvoiceDocuments.codeNumber, "CON-T1"));
    fake.status.set(valid.externalUuid!, { status: "Valid", rejectRequestDateTime: "2026-12-24T04:00:00Z", reason: "Wrong buyer name" });
    expect(await refreshDocument(userId, valid.id)).toMatchObject({ status: "Valid", changed: true });
    expect(await reload(valid.id)).toMatchObject({ status: "rejection_requested", statusReason: "Wrong buyer name" });
  });

  it("cancels within 72 hours with a reason, and explains LHDN's refusals", async () => {
    const [doc] = await db().select().from(schema.einvoiceDocuments).where(eq(schema.einvoiceDocuments.codeNumber, "CON-T1"));
    await expect(cancelEinvoice(userId, doc.id, "x")).rejects.toThrow(/reason/);
    fake.cancelError = { status: 400, code: "ActiveReferencingDocuments" };
    await expect(cancelEinvoice(userId, doc.id, "Wrong buyer details")).rejects.toThrow(/cancel the note first/);
    fake.cancelError = null;
    await cancelEinvoice(userId, doc.id, "Wrong buyer details");
    const cancelled = await reload(doc.id);
    expect(cancelled).toMatchObject({ status: "cancelled", statusReason: "Wrong buyer details" });
    const put = fake.calls.filter((c) => c.method === "PUT").at(-1)!;
    expect(JSON.parse(put.body)).toEqual({ status: "cancelled", reason: "Wrong buyer details" });
    await expect(cancelEinvoice(userId, doc.id, "Again please")).rejects.toThrow(/Only a valid e-Invoice/);

    // Past the 72-hour window the ERP does not try.
    const old = await insertReady(docOf("CON-T7", 1000));
    await submitEinvoices(userId, [old.id]);
    const sent = await reload(old.id);
    fake.status.set(sent.externalUuid!, { status: "Valid" });
    await refreshDocument(null, old.id);
    await db().update(schema.einvoiceDocuments).set({ validatedAt: new Date(Date.now() - 73 * 3600_000) }).where(eq(schema.einvoiceDocuments.id, old.id));
    const putsBefore = fake.calls.filter((c) => c.method === "PUT").length;
    await expect(cancelEinvoice(userId, old.id, "Too late now")).rejects.toThrow(/72-hour/);
    expect(fake.calls.filter((c) => c.method === "PUT").length).toBe(putsBefore);
  });

  it("follows a cancellation made in the MyInvois portal", async () => {
    const d = await insertReady(docOf("CON-T8", 1000));
    await submitEinvoices(userId, [d.id]);
    const sent = await reload(d.id);
    fake.status.set(sent.externalUuid!, { status: "Valid" });
    await refreshDocument(null, d.id);
    fake.status.set(sent.externalUuid!, { status: "Cancelled", reason: "Cancelled in the portal" });
    await pollEinvoices({ documents: true });
    expect(await reload(d.id)).toMatchObject({ status: "cancelled", statusReason: "Cancelled in the portal" });
  });
});

describe("environments", () => {
  it("submits to the environment set in Settings, and production needs its own credentials", async () => {
    await saveSettings("einvoice", { environment: "production" }, userId);
    const d = await insertReady(docOf("CON-T9", 1000));
    await expect(submitEinvoices(userId, [d.id])).rejects.toThrow(/MyInvois production client ID/);
    await saveSettings("einvoice", { environment: "sandbox" }, userId);
  });
});
