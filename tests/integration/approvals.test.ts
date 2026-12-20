/**
 * Phase 2 approvals: journals, expenses, supplier invoices and payments at or above their thresholds are held
 * for a second person, nothing reaches the ledger until approval, the person who raised or prepared a document
 * cannot approve it (and the database refuses it), Finance Managers are held to their limit, and decided
 * requests cannot be changed.
 */
import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeDb, db, schema } from "@/lib/db";
import type { Role } from "@/lib/db/schema";
import { accountBalances } from "@/lib/services/ledger";
import { createSupplierInvoice } from "@/lib/services/purchasing";
import { approveRequest, cancelRequest, rejectRequest, submitForPosting } from "@/lib/services/approvals";
import { reconcileAll } from "@/lib/services/reconciliation";
import { getSettings, saveSettings } from "@/lib/settings";
import { resetDatabase } from "../helpers/db";

type U = { id: string; role: Role };
let acc: U, acc2: U, fm: U, dir: U;
let bankId = "";
let rentalId = "";
let supplierId = "";
const DATE = "2026-12-10";

async function user(role: Role, email: string): Promise<U> {
  const [u] = await db().insert(schema.users).values({ email, name: email.split("@")[0], role, passwordHash: "x" }).returning();
  return { id: u.id, role };
}
const balance = async (code: string) => ((await accountBalances(db(), { to: "2099-12-31", codes: [code] }))[0]?.netSen ?? 0) / 100;
const entriesFrom = async (sourceType: string) => (await db().select().from(schema.journalEntries).where(eq(schema.journalEntries.sourceType, sourceType))).length;
const pgError = (p: Promise<unknown>) => p.then(() => "no error", (e: { cause?: { message?: string }; message: string }) => e.cause?.message ?? e.message);
const journal = (amount: number, description = "Partner capital introduced") => ({
  date: DATE,
  description,
  lines: [
    { accountCode: "1010", debit: amount },
    { accountCode: "3000", credit: amount },
  ],
});

beforeAll(async () => {
  await resetDatabase();
  acc = await user("accountant", "acc1@example.com");
  acc2 = await user("accountant", "acc2@example.com");
  fm = await user("finance_manager", "fm@example.com");
  dir = await user("director", "director@example.com");
  [{ id: bankId }] = await db().select().from(schema.bankAccounts).limit(1);
  [{ id: rentalId }] = await db().select().from(schema.expenseCategories).where(eq(schema.expenseCategories.name, "Rental"));
  [{ id: supplierId }] = await db().insert(schema.suppliers).values({ code: "APR1", name: "Example Packaging Sdn Bhd", paymentTermsDays: 30 }).returning();
});
afterAll(async () => {
  await closeDb();
});

describe("defaults", () => {
  it("hold every journal and payment, expenses from RM 1,000 and supplier invoices from RM 5,000, with a RM 20,000 Finance Manager limit", async () => {
    const s = await getSettings("approvals");
    expect(s).toMatchObject({ journalsRequireApproval: true, journalThreshold: 0, expenseThreshold: 1000, supplierInvoiceThreshold: 5000, paymentThreshold: 0, voidsRequireApproval: true, financeManagerLimit: 20000 });
  });
});

describe("manual journals", () => {
  it("holds the journal, posts nothing, and posts it only when someone else approves", async () => {
    const r = await submitForPosting("manual_journal", journal(5000), acc);
    expect(r.status).toBe("pending");
    if (r.status !== "pending") return;
    expect(r.requestNo).toMatch(/^APR-\d{4}-00001$/);
    expect(r.approvers).toBe(2); // the Finance Manager and the Director
    expect(await entriesFrom("manual")).toBe(0);
    expect(await balance("1010")).toBe(0);

    await expect(approveRequest(r.requestId, acc)).rejects.toThrow(/You raised this request/);
    await expect(approveRequest(r.requestId, acc2)).rejects.toThrow(/cannot approve postings/);

    const { request, result } = await approveRequest(r.requestId, fm, "Bank-in slip seen");
    expect(request).toMatchObject({ status: "approved", decidedBy: fm.id, resultType: "journal_entry", resultRef: result.ref });
    expect(await balance("1010")).toBe(5000);
    const [je] = await db().select().from(schema.journalEntries).where(eq(schema.journalEntries.id, result.id));
    expect(je.createdBy).toBe(acc.id); // prepared by the accountant; the approval is on the request
    const logs = await db().select().from(schema.auditLogs).where(eq(schema.auditLogs.entityId, r.requestId));
    expect(logs.map((l) => l.action).sort()).toEqual(["approval.approve", "approval.request"]);
  });

  it("refuses at submission a journal that could not post, so no request is raised", async () => {
    const before = (await db().select().from(schema.approvalRequests)).length;
    await expect(submitForPosting("manual_journal", { date: DATE, description: "Unbalanced", lines: [{ accountCode: "1010", debit: 10 }, { accountCode: "3000", credit: 9 }] }, acc)).rejects.toThrow(/must equal credits/);
    await expect(submitForPosting("manual_journal", { date: DATE, description: "Stock by journal", lines: [{ accountCode: "1200", debit: 10 }, { accountCode: "3000", credit: 10 }] }, acc)).rejects.toThrow(/Inventory \(1200\)/);
    expect((await db().select().from(schema.approvalRequests)).length).toBe(before);
  });

  it("holds a Finance Manager to their limit, and lets a Director approve above it", async () => {
    const r = await submitForPosting("manual_journal", journal(25000, "Partner loan"), acc);
    if (r.status !== "pending") throw new Error("expected a request");
    await expect(approveRequest(r.requestId, fm)).rejects.toThrow(/above your approval limit of RM 20,000.00/);
    await approveRequest(r.requestId, dir);
    expect(await balance("1010")).toBe(30000);
  });

  it("holds the Finance Manager's own journal for someone else", async () => {
    const r = await submitForPosting("manual_journal", journal(100, "Petty cash top-up"), fm);
    if (r.status !== "pending") throw new Error("expected a request");
    await expect(approveRequest(r.requestId, fm)).rejects.toThrow(/You raised this request/);
    expect(r.approvers).toBe(1); // only the Director
    await approveRequest(r.requestId, dir);
  });

  it("needs a reason to reject, refuses self-rejection, and leaves the ledger alone", async () => {
    const r = await submitForPosting("manual_journal", journal(700, "Unclear transfer"), acc);
    if (r.status !== "pending") throw new Error("expected a request");
    await expect(rejectRequest(r.requestId, fm, "")).rejects.toThrow(/reason/);
    await expect(rejectRequest(r.requestId, acc, "Changed my mind")).rejects.toThrow(/cancel it instead/);
    const done = await rejectRequest(r.requestId, fm, "No bank evidence attached");
    expect(done).toMatchObject({ status: "rejected", decisionNote: "No bank evidence attached" });
    await expect(approveRequest(r.requestId, dir)).rejects.toThrow(/already rejected/);
    expect(await balance("1010")).toBe(30100);
  });

  it("lets only the requester cancel", async () => {
    const r = await submitForPosting("manual_journal", journal(50), acc);
    if (r.status !== "pending") throw new Error("expected a request");
    await expect(cancelRequest(r.requestId, acc2)).rejects.toThrow(/Only the person who raised/);
    expect((await cancelRequest(r.requestId, acc)).status).toBe("cancelled");
  });

  it("posts directly when approval is switched off for journals", async () => {
    await saveSettings("approvals", { ...(await getSettings("approvals")), journalsRequireApproval: false }, null);
    const r = await submitForPosting("manual_journal", journal(10, "Rounding"), acc);
    expect(r.status).toBe("posted");
    await saveSettings("approvals", { ...(await getSettings("approvals")), journalsRequireApproval: true }, null);
  });
});

describe("expenses", () => {
  const exp = (amount: number) => ({ expenseDate: DATE, categoryId: rentalId, description: "Studio rent", amount, taxAmount: 0, paymentMethod: "bank" as const, bankAccountId: bankId });

  it("posts an expense below RM 1,000 at once and holds one at RM 1,000", async () => {
    expect((await submitForPosting("expense", exp(999.99), acc)).status).toBe("posted");
    const r = await submitForPosting("expense", exp(1000), acc);
    expect(r.status).toBe("pending");
    if (r.status !== "pending") return;
    expect((await db().select().from(schema.expenses)).length).toBe(1);
    const { result } = await approveRequest(r.requestId, fm);
    expect(result.ref).toMatch(/^EXP-/);
    expect((await db().select().from(schema.expenses)).length).toBe(2);
  });

  it("holds the void of a posted expense at its threshold", async () => {
    const [big] = await db().select().from(schema.expenses).where(eq(schema.expenses.total, "1000.00"));
    const r = await submitForPosting("expense_void", { id: big.id, reason: "Paid twice in error" }, acc2);
    if (r.status !== "pending") throw new Error("expected a request");
    await expect(submitForPosting("expense_void", { id: big.id, reason: "Again" }, acc2)).rejects.toThrow(/already waiting for approval/);
    expect((await db().select().from(schema.expenses).where(eq(schema.expenses.id, big.id)))[0].status).not.toBe("void");
    await approveRequest(r.requestId, fm);
    expect((await db().select().from(schema.expenses).where(eq(schema.expenses.id, big.id)))[0].status).toBe("void");
  });
});

describe("supplier invoices and payments", () => {
  let invoiceId = "";

  it("blocks the person who prepared a draft invoice from approving it, even when someone else submitted it", async () => {
    const inv = await createSupplierInvoice(fm.id, { supplierId, supplierInvoiceNo: "PK-889", invoiceDate: DATE, currency: "MYR", exchangeRate: 1, lines: [{ description: "Mailer boxes", accountCode: "6100", quantity: 1000, unitPrice: 6 }] });
    invoiceId = inv.id;
    const r = await submitForPosting("supplier_invoice", { id: inv.id }, acc);
    if (r.status !== "pending") throw new Error("expected a request");
    await expect(approveRequest(r.requestId, fm)).rejects.toThrow(/You prepared this document/);
    // The database refuses it even if the application check were bypassed.
    const err = await pgError(db().execute(sql`UPDATE approval_requests SET status = 'approved', decided_by = ${fm.id}, decided_at = now(), result_type = 'x' WHERE id = ${r.requestId}`));
    expect(err).toMatch(/approval_requests_no_self_approval/);
    await approveRequest(r.requestId, dir);
    const [posted] = await db().select().from(schema.supplierInvoices).where(eq(schema.supplierInvoices.id, inv.id));
    expect(posted.status).toBe("posted");
    expect(await balance("2000")).toBe(-6000);
  });

  it("refuses a second payment request against an invoice already waiting in one, then pays on approval", async () => {
    const pay = { supplierId, paymentDate: DATE, bankAccountId: bankId, amount: 6000, reference: "IBG 1201", allocations: [{ supplierInvoiceId: invoiceId, amount: 6000 }] };
    const r = await submitForPosting("supplier_payment", pay, acc);
    if (r.status !== "pending") throw new Error("expected a request");
    await expect(submitForPosting("supplier_payment", { ...pay, reference: "IBG 1202" }, acc2)).rejects.toThrow(/already in payment request APR-/);
    expect(await balance("2000")).toBe(-6000);
    await approveRequest(r.requestId, fm);
    expect(await balance("2000")).toBe(0);
    expect((await db().select().from(schema.supplierInvoices).where(eq(schema.supplierInvoices.id, invoiceId)))[0].status).toBe("paid");
  });

  it("cancels the approval request when a draft invoice waiting for it is voided", async () => {
    const inv = await createSupplierInvoice(acc.id, { supplierId, supplierInvoiceNo: "PK-900", invoiceDate: DATE, currency: "MYR", exchangeRate: 1, lines: [{ description: "Tissue paper", accountCode: "6100", quantity: 1, unitPrice: 8000 }] });
    const r = await submitForPosting("supplier_invoice", { id: inv.id }, acc);
    if (r.status !== "pending") throw new Error("expected a request");
    const { voidSupplierInvoice } = await import("@/lib/services/purchasing");
    await voidSupplierInvoice(inv.id, acc.id, "Duplicate of PK-889");
    const [req] = await db().select().from(schema.approvalRequests).where(eq(schema.approvalRequests.id, r.requestId));
    expect(req.status).toBe("cancelled");
  });

  it("refuses at approval a request that can no longer post, and posts nothing", async () => {
    const inv = await createSupplierInvoice(acc.id, { supplierId, supplierInvoiceNo: "PK-901", invoiceDate: DATE, currency: "MYR", exchangeRate: 1, lines: [{ description: "Labels", accountCode: "6100", quantity: 1, unitPrice: 300 }] });
    const { postSupplierInvoice } = await import("@/lib/services/purchasing");
    await postSupplierInvoice(inv.id, acc.id);
    const pay = { supplierId, paymentDate: DATE, bankAccountId: bankId, amount: 300, allocations: [{ supplierInvoiceId: inv.id, amount: 300 }] };
    const r1 = await submitForPosting("supplier_payment", pay, acc);
    if (r1.status !== "pending") throw new Error("expected a request");
    // Lock the period after the request: approving must now fail without posting anything.
    await saveSettings("accounting", { ...(await getSettings("accounting")), lockDate: "2026-12-15" }, null);
    await expect(approveRequest(r1.requestId, fm)).rejects.toThrow(/could not be posted/);
    const [req] = await db().select().from(schema.approvalRequests).where(eq(schema.approvalRequests.id, r1.requestId));
    expect(req.status).toBe("pending");
    expect(await entriesFrom("supplier_payment")).toBe(1);
    await saveSettings("accounting", { ...(await getSettings("accounting")), lockDate: "" }, null);
    await rejectRequest(r1.requestId, fm, "Period closed; re-enter with the actual payment date");
  });
});

describe("the approval record", () => {
  it("cannot be changed once decided, cannot be deleted, and cannot change what it asks for", async () => {
    const [decided] = await db().select().from(schema.approvalRequests).where(eq(schema.approvalRequests.status, "approved")).limit(1);
    expect(await pgError(db().execute(sql`UPDATE approval_requests SET decision_note = 'edited' WHERE id = ${decided.id}`))).toMatch(/is approved and cannot be changed/);
    expect(await pgError(db().execute(sql`DELETE FROM approval_requests WHERE id = ${decided.id}`))).toMatch(/cannot be deleted/);
    const r = await submitForPosting("manual_journal", journal(20), acc);
    if (r.status !== "pending") throw new Error("expected a request");
    expect(await pgError(db().execute(sql`UPDATE approval_requests SET amount_myr = 1 WHERE id = ${r.requestId}`))).toMatch(/cannot be changed; cancel it/);
    expect(await pgError(db().execute(sql`UPDATE approval_requests SET payload = '{}'::jsonb WHERE id = ${r.requestId}`))).toMatch(/cannot be changed; cancel it/);
    await cancelRequest(r.requestId, acc);
  });

  it("leaves every control account equal to its subledger", async () => {
    expect((await reconcileAll()).allClear).toBe(true);
    const pending = await db().select().from(schema.approvalRequests).where(and(eq(schema.approvalRequests.status, "pending")));
    expect(pending).toEqual([]);
  });
});
