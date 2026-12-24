/**
 * Approval of postings: manual journals, expenses, supplier invoices and supplier payments, and the voids and
 * reversals that undo them.
 *
 * A posting whose amount reaches its type's threshold (Settings → Business rules → Approvals) is not posted when
 * it is entered. It is checked by running it in a transaction that is rolled back, so a request that cannot post
 * is refused at once, and then held as an approval request with its validated input. Approving it runs the same
 * posting in the transaction that marks the request approved, so the ledger never holds an unapproved entry and
 * an approved request always has its entry.
 *
 * Who may approve: a user with accounting.approve who neither raised the request nor prepared the document
 * (the database refuses it too), up to their role's limit. Finance Managers approve up to the limit in settings;
 * Directors and the Super Administrator have no limit. Below the threshold, documents post directly as before.
 */
import { and, desc, eq, inArray, ne, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { db, schema, type Tx } from "@/lib/db";
import type { ApprovalType, DraftKind, Role } from "@/lib/db/schema";
import { can } from "@/lib/auth/rbac";
import { audit } from "@/lib/audit";
import { DomainError } from "@/lib/errors";
import { fromSen, toSen } from "@/lib/money";
import { notify } from "@/lib/notifications";
import { nextNumber } from "@/lib/sequences";
import { getSettings, type Settings } from "@/lib/settings";
import { createExpenseTx, createManualJournalTx, reverseJournalTx, voidExpenseTx, type ExpenseInput, type ManualJournalInput } from "./accounting";
import { createSupplierPaymentTx, postSupplierInvoiceTx, voidSupplierInvoiceTx, voidSupplierPaymentTx, type SupplierPaymentInput } from "./purchasing";
import { consumeDraft } from "./drafts";

export class ApprovalError extends DomainError {}

type Rule = "journal" | "expense" | "supplierInvoice" | "payment";
type Described = { amountSen: number; summary: string; documentId?: string | null; preparedBy?: string | null };
export type PostedResult = { type: string; id: string; ref: string; message: string; href: string };

type Handler<P> = {
  label: string;
  rule: Rule;
  /** Undoes a posted document; held only while "voids and reversals" approval is on. */
  undo?: boolean;
  /** Checks the input refers to something that exists and works out what is at stake. `requestId`: the request being approved. */
  describe(tx: Tx, payload: P, userId: string, requestId?: string): Promise<Described>;
  /** The posting itself, run as the requester. */
  run(tx: Tx, payload: P, userId: string): Promise<PostedResult>;
};

/** A message as a sentence ending in one full stop. */
const sentence = (m: string) => (/[.!?]$/.test(m.trim()) ? m.trim() : `${m.trim()}.`);
const rm = (sen: number) => `RM ${Number(fromSen(sen)).toLocaleString("en-MY", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const manualJournal: Handler<ManualJournalInput> = {
  label: "Manual journal",
  rule: "journal",
  async describe(_tx, p) {
    return { amountSen: p.lines.reduce((a, l) => a + toSen(l.debit ?? 0), 0), summary: p.description };
  },
  async run(tx, p, userId) {
    const je = await createManualJournalTx(tx, userId, p);
    if (!je) throw new ApprovalError("The journal produced no entry");
    return { type: "journal_entry", id: je.id, ref: je.entryNo, message: `Posted ${je.entryNo}.`, href: `/accounting/journal/${je.id}` };
  },
};

type ReversalInput = { entryId: string; reason: string; date: string };
const journalReversal: Handler<ReversalInput> = {
  label: "Journal reversal",
  rule: "journal",
  undo: true,
  async describe(tx, p) {
    const [je] = await tx.select().from(schema.journalEntries).where(eq(schema.journalEntries.id, p.entryId)).limit(1);
    if (!je) throw new ApprovalError("Journal entry not found");
    if (je.sourceType !== "manual") throw new ApprovalError("Only manual journals can be reversed here. Void or correct the source document instead.");
    const [{ total }] = (await tx.execute<{ total: string }>(sql`SELECT COALESCE(SUM(debit), 0) AS total FROM journal_lines WHERE journal_entry_id = ${je.id}`)).rows;
    return { amountSen: toSen(total), summary: `Reverse ${je.entryNo}: ${p.reason}`, documentId: je.id };
  },
  async run(tx, p, userId) {
    const je = await reverseJournalTx(tx, p.entryId, userId, p.reason, p.date);
    if (!je) throw new ApprovalError("The reversal produced no entry");
    return { type: "journal_entry", id: je.id, ref: je.entryNo, message: `Reversed by ${je.entryNo}.`, href: `/accounting/journal/${je.id}` };
  },
};

const expense: Handler<ExpenseInput> = {
  label: "Expense",
  rule: "expense",
  async describe(_tx, p) {
    return { amountSen: toSen(p.amount) + toSen(p.taxAmount ?? 0), summary: [p.description, p.payee].filter(Boolean).join(" — ") };
  },
  async run(tx, p, userId) {
    const exp = await createExpenseTx(tx, userId, p);
    return { type: "expense", id: exp.id, ref: exp.expenseNo, message: `Recorded ${exp.expenseNo}.`, href: `/accounting/expenses?q=${encodeURIComponent(exp.expenseNo)}` };
  },
};

type VoidInput = { id: string; reason: string };
const expenseVoid: Handler<VoidInput> = {
  label: "Expense void",
  rule: "expense",
  undo: true,
  async describe(tx, p) {
    const [exp] = await tx.select().from(schema.expenses).where(eq(schema.expenses.id, p.id)).limit(1);
    if (!exp) throw new ApprovalError("Expense not found");
    if (exp.status === "void") throw new ApprovalError(`${exp.expenseNo} is already void`);
    return { amountSen: toSen(exp.total), summary: `Void ${exp.expenseNo} (${exp.description}): ${p.reason}`, documentId: exp.id };
  },
  async run(tx, p, userId) {
    const exp = await voidExpenseTx(tx, p.id, userId, p.reason);
    return { type: "expense", id: exp.id, ref: exp.expenseNo, message: `${exp.expenseNo} voided and its posting reversed.`, href: `/accounting/expenses?q=${encodeURIComponent(exp.expenseNo)}` };
  },
};

async function loadInvoice(tx: Tx, id: string) {
  const [row] = await tx
    .select({ inv: schema.supplierInvoices, supplier: schema.suppliers.name })
    .from(schema.supplierInvoices)
    .innerJoin(schema.suppliers, eq(schema.suppliers.id, schema.supplierInvoices.supplierId))
    .where(eq(schema.supplierInvoices.id, id))
    .limit(1);
  if (!row) throw new ApprovalError("Supplier invoice not found");
  return row;
}

const supplierInvoice: Handler<{ id: string }> = {
  label: "Supplier invoice",
  rule: "supplierInvoice",
  async describe(tx, p) {
    const { inv, supplier } = await loadInvoice(tx, p.id);
    if (inv.status !== "draft") throw new ApprovalError(`${inv.internalNo} is ${inv.status.replace("_", " ")}, not a draft`);
    return { amountSen: toSen(inv.totalMyr), summary: `${inv.internalNo} — invoice ${inv.supplierInvoiceNo} from ${supplier}`, documentId: inv.id, preparedBy: inv.createdBy };
  },
  async run(tx, p, userId) {
    await postSupplierInvoiceTx(tx, p.id, userId);
    const { inv } = await loadInvoice(tx, p.id);
    return { type: "supplier_invoice", id: inv.id, ref: inv.internalNo, message: `${inv.internalNo} posted to accounts payable.`, href: `/purchasing/invoices/${inv.id}` };
  },
};

const supplierInvoiceVoid: Handler<VoidInput> = {
  label: "Supplier invoice void",
  rule: "supplierInvoice",
  undo: true,
  async describe(tx, p) {
    const { inv } = await loadInvoice(tx, p.id);
    if (inv.status === "void") throw new ApprovalError(`${inv.internalNo} is already void`);
    return { amountSen: toSen(inv.totalMyr), summary: `Void ${inv.internalNo} (invoice ${inv.supplierInvoiceNo}): ${p.reason}`, documentId: inv.id };
  },
  async run(tx, p, userId) {
    await voidSupplierInvoiceTx(tx, p.id, userId, p.reason);
    const { inv } = await loadInvoice(tx, p.id);
    return { type: "supplier_invoice", id: inv.id, ref: inv.internalNo, message: `${inv.internalNo} voided.`, href: `/purchasing/invoices/${inv.id}` };
  },
};

const supplierPayment: Handler<SupplierPaymentInput> = {
  label: "Supplier payment",
  rule: "payment",
  async describe(tx, p, _userId, requestId) {
    const [s] = await tx.select({ name: schema.suppliers.name }).from(schema.suppliers).where(eq(schema.suppliers.id, p.supplierId)).limit(1);
    if (!s) throw new ApprovalError("Supplier not found");
    // Two payment requests against one invoice could each pass on their own and together overpay it.
    for (const a of p.allocations.filter((x) => toSen(x.amount) > 0)) {
      const [dup] = (
        await tx.execute<{ request_no: string }>(sql`
          SELECT request_no FROM approval_requests
          WHERE status = 'pending' AND document_type = 'supplier_payment' AND id IS DISTINCT FROM ${requestId ?? null}::uuid
            AND payload->'allocations' @> ${JSON.stringify([{ supplierInvoiceId: a.supplierInvoiceId }])}::jsonb
          LIMIT 1`)
      ).rows;
      if (dup) throw new ApprovalError(`An invoice in this payment is already in payment request ${dup.request_no}, waiting for approval. Wait for that decision, or cancel it first.`);
    }
    return { amountSen: toSen(p.amount), summary: `To ${s.name}${p.reference ? ` (${p.reference})` : ""}`, documentId: null };
  },
  async run(tx, p, userId) {
    const pay = await createSupplierPaymentTx(tx, userId, p);
    return { type: "supplier_payment", id: pay.id, ref: pay.paymentNo, message: `${pay.paymentNo} recorded.`, href: `/purchasing/payments?supplier=${p.supplierId}` };
  },
};

const supplierPaymentVoid: Handler<VoidInput> = {
  label: "Supplier payment void",
  rule: "payment",
  undo: true,
  async describe(tx, p) {
    const [pay] = await tx.select().from(schema.supplierPayments).where(eq(schema.supplierPayments.id, p.id)).limit(1);
    if (!pay) throw new ApprovalError("Supplier payment not found");
    if (pay.status === "void") throw new ApprovalError(`${pay.paymentNo} is already void`);
    return { amountSen: toSen(pay.amountMyr), summary: `Void ${pay.paymentNo}: ${p.reason}`, documentId: pay.id };
  },
  async run(tx, p, userId) {
    const r = await voidSupplierPaymentTx(tx, userId, p.id, p.reason);
    const [pay] = await tx.select({ supplierId: schema.supplierPayments.supplierId }).from(schema.supplierPayments).where(eq(schema.supplierPayments.id, p.id)).limit(1);
    return { type: "supplier_payment", id: p.id, ref: r.paymentNo, message: `${r.paymentNo} voided${r.invoicesReopened ? `; ${r.invoicesReopened} invoice(s) open again` : ""}.`, href: `/purchasing/payments?supplier=${pay.supplierId}` };
  },
};

const HANDLERS: { [K in ApprovalType]: Handler<never> } = {
  manual_journal: manualJournal as Handler<never>,
  journal_reversal: journalReversal as Handler<never>,
  expense: expense as Handler<never>,
  expense_void: expenseVoid as Handler<never>,
  supplier_invoice: supplierInvoice as Handler<never>,
  supplier_invoice_void: supplierInvoiceVoid as Handler<never>,
  supplier_payment: supplierPayment as Handler<never>,
  supplier_payment_void: supplierPaymentVoid as Handler<never>,
};

export type ApprovalPayloads = {
  manual_journal: ManualJournalInput;
  journal_reversal: ReversalInput;
  expense: ExpenseInput;
  expense_void: VoidInput;
  supplier_invoice: { id: string };
  supplier_invoice_void: VoidInput;
  supplier_payment: SupplierPaymentInput;
  supplier_payment_void: VoidInput;
};

export const APPROVAL_LABELS = Object.fromEntries(Object.entries(HANDLERS).map(([k, h]) => [k, h.label])) as Record<ApprovalType, string>;

/* ───────────────────────────── Rules ───────────────────────────── */

type ApprovalSettings = Settings<"approvals">;

/** Ringgit threshold in sen from which this type needs approval, or null when it never does. */
export function thresholdSen(type: ApprovalType, s: ApprovalSettings): number | null {
  const h = HANDLERS[type];
  if (h.undo && !s.voidsRequireApproval) return null;
  const [on, min] = {
    journal: [s.journalsRequireApproval, s.journalThreshold],
    expense: [s.expensesRequireApproval, s.expenseThreshold],
    supplierInvoice: [s.supplierInvoicesRequireApproval, s.supplierInvoiceThreshold],
    payment: [s.paymentsRequireApproval, s.paymentThreshold],
  }[h.rule] as [boolean, number];
  return on ? toSen(min) : null;
}

/** The most a role may approve, in sen: none without accounting.approve; Finance Managers up to their limit. */
export function approvalLimitSen(role: Role, s: ApprovalSettings): number {
  if (!can(role, "accounting.approve")) return 0;
  return role === "finance_manager" ? toSen(s.financeManagerLimit) : Number.POSITIVE_INFINITY;
}

/** Active users other than `exclude` who could approve this amount. */
export async function eligibleApprovers(tx: Tx | ReturnType<typeof db>, amountSen: number, exclude: string[]) {
  const s = await getSettings("approvals", tx);
  const users = await tx.select({ id: schema.users.id, name: schema.users.name, role: schema.users.role }).from(schema.users).where(eq(schema.users.isActive, true));
  return users.filter((u) => !exclude.includes(u.id) && approvalLimitSen(u.role as Role, s) >= amountSen);
}

/* ───────────────────────────── Submitting ───────────────────────────── */

export type SubmitResult =
  | ({ status: "posted" } & PostedResult)
  | { status: "pending"; requestId: string; requestNo: string; message: string; href: string; approvers: number };

class DryRunDone extends Error {}

/**
 * Posts the document, or holds it for approval when its amount reaches the threshold. A held document is run in
 * a savepoint that is rolled back first, so input that would fail now is refused now.
 */
export async function submitForPosting<K extends ApprovalType>(
  type: K,
  payload: ApprovalPayloads[K],
  user: { id: string; role: Role },
  /** Posting a saved draft: it is deleted in the same transaction, and whoever saved it counts as having prepared it. */
  opts: { draft?: { kind: DraftKind; id: string } | null } = {},
): Promise<SubmitResult> {
  const h = HANDLERS[type] as unknown as Handler<ApprovalPayloads[K]>;
  return db().transaction(async (tx) => {
    const drafted = opts.draft ? await consumeDraft(tx, user, opts.draft.kind, opts.draft.id) : null;
    const s = await getSettings("approvals", tx);
    const d = await h.describe(tx, payload, user.id);
    const min = thresholdSen(type, s);
    if (min === null || d.amountSen < min) return { status: "posted" as const, ...(await h.run(tx, payload, user.id)) };

    await tx
      .transaction(async (sp) => {
        await h.run(sp, payload, user.id);
        throw new DryRunDone();
      })
      .catch((e: unknown) => {
        if (!(e instanceof DryRunDone)) throw e;
      });

    if (d.documentId) {
      const [open] = await tx
        .select({ requestNo: schema.approvalRequests.requestNo })
        .from(schema.approvalRequests)
        .where(and(eq(schema.approvalRequests.documentType, type), eq(schema.approvalRequests.documentId, d.documentId), eq(schema.approvalRequests.status, "pending")))
        .limit(1);
      if (open) throw new ApprovalError(`This is already waiting for approval as ${open.requestNo}`);
    }
    const preparedBy = d.preparedBy ?? drafted?.createdBy ?? user.id;
    const requestNo = await nextNumber(tx, "APR");
    const [req] = await tx
      .insert(schema.approvalRequests)
      .values({ requestNo, documentType: type, payload: payload as Record<string, unknown>, documentId: d.documentId ?? null, amountMyr: fromSen(d.amountSen), summary: d.summary, requestedBy: user.id, preparedBy })
      .returning();
    await audit({ userId: user.id, action: "approval.request", entityType: "approval_request", entityId: req.id, summary: `${requestNo} ${h.label} ${rm(d.amountSen)}: ${d.summary}` }, tx);
    await notify({ type: "approval_requested", title: `${h.label} waiting for approval`, body: `${requestNo}: ${d.summary} — ${rm(d.amountSen)}`, entityType: "approval_request", entityId: req.id, permission: "accounting.approve", dedupeKey: `approval:${req.id}` }, tx);
    const approvers = (await eligibleApprovers(tx, d.amountSen, [user.id, preparedBy])).length;
    const who = approvers ? "Another approver must approve it before it is posted." : "No other active user can approve this amount yet: add a Finance Manager or Director under Settings → Users, or ask the Super Administrator to review the approval rules.";
    return { status: "pending" as const, requestId: req.id, requestNo, message: `Sent for approval as ${requestNo}. ${who}`, href: `/accounting/approvals/${req.id}`, approvers };
  });
}

/** Response for an API route: what was posted, or the approval request it is waiting on. */
export function submitResponse(r: SubmitResult) {
  return r.status === "posted" ? { id: r.id, message: r.message, redirect: r.href } : { pending: true, requestId: r.requestId, message: r.message, redirect: r.href };
}

/* ───────────────────────────── Deciding ───────────────────────────── */

async function lockRequest(tx: Tx, id: string) {
  const [req] = await tx.select().from(schema.approvalRequests).where(eq(schema.approvalRequests.id, id)).for("update").limit(1);
  if (!req) throw new ApprovalError("Approval request not found");
  if (req.status !== "pending") throw new ApprovalError(`${req.requestNo} is already ${req.status}`);
  return req;
}

export async function approveRequest(id: string, user: { id: string; role: Role }, note?: string | null) {
  return db().transaction(async (tx) => {
    const req = await lockRequest(tx, id);
    if (req.requestedBy === user.id) throw new ApprovalError("You raised this request, so someone else must approve it");
    if (req.preparedBy === user.id) throw new ApprovalError("You prepared this document, so someone else must approve it");
    const s = await getSettings("approvals", tx);
    const amountSen = toSen(req.amountMyr);
    const limit = approvalLimitSen(user.role, s);
    if (limit === 0) throw new ApprovalError("Your role cannot approve postings");
    if (amountSen > limit) throw new ApprovalError(`${rm(amountSen)} is above your approval limit of ${rm(limit)}; a Director or the Super Administrator must approve it`);
    const h = HANDLERS[req.documentType] as Handler<unknown>;
    // The document may have changed since the request: it must still exist, be in the same state and amount.
    const d = await h.describe(tx, req.payload, req.requestedBy, req.id).catch((e: unknown) => {
      throw e instanceof DomainError ? new ApprovalError(`${req.requestNo} can no longer be posted: ${sentence(e.message)} Reject it instead.`) : e;
    });
    if (d.amountSen !== amountSen) throw new ApprovalError(`The amount is now ${rm(d.amountSen)}, not the ${rm(amountSen)} requested; reject ${req.requestNo} and ask for a new request`);
    let result: PostedResult;
    try {
      result = await h.run(tx, req.payload, req.requestedBy);
    } catch (e) {
      if (e instanceof DomainError) throw new ApprovalError(`${req.requestNo} could not be posted: ${sentence(e.message)} Nothing was posted; reject it, or have it corrected and raised again.`);
      throw e;
    }
    const [done] = await tx
      .update(schema.approvalRequests)
      .set({ status: "approved", decidedBy: user.id, decidedAt: new Date(), decisionNote: note?.trim() || null, resultType: result.type, resultId: result.id, resultRef: result.ref })
      .where(eq(schema.approvalRequests.id, id))
      .returning();
    await audit({ userId: user.id, action: "approval.approve", entityType: "approval_request", entityId: id, summary: `${req.requestNo} approved (${h.label} ${rm(amountSen)}): posted ${result.ref}` }, tx);
    return { request: done, result };
  });
}

export async function rejectRequest(id: string, user: { id: string; role: Role }, reason: string) {
  if (!reason?.trim() || reason.trim().length < 3) throw new ApprovalError("Give the reason for rejecting it, so the requester can correct it");
  return db().transaction(async (tx) => {
    const req = await lockRequest(tx, id);
    if (req.requestedBy === user.id) throw new ApprovalError("This is your own request: cancel it instead");
    if (req.preparedBy === user.id) throw new ApprovalError("You prepared this document, so someone else must decide on it");
    if (!can(user.role, "accounting.approve")) throw new ApprovalError("Your role cannot decide on postings");
    const [done] = await tx
      .update(schema.approvalRequests)
      .set({ status: "rejected", decidedBy: user.id, decidedAt: new Date(), decisionNote: reason.trim() })
      .where(eq(schema.approvalRequests.id, id))
      .returning();
    await audit({ userId: user.id, action: "approval.reject", entityType: "approval_request", entityId: id, summary: `${req.requestNo} rejected: ${reason.trim()}` }, tx);
    return done;
  });
}

export async function cancelRequest(id: string, user: { id: string }, reason?: string | null) {
  return db().transaction(async (tx) => {
    const req = await lockRequest(tx, id);
    if (req.requestedBy !== user.id) throw new ApprovalError("Only the person who raised a request can cancel it; an approver can reject it");
    const [done] = await tx
      .update(schema.approvalRequests)
      .set({ status: "cancelled", decidedBy: user.id, decidedAt: new Date(), decisionNote: reason?.trim() || "Cancelled by the requester" })
      .where(eq(schema.approvalRequests.id, id))
      .returning();
    await audit({ userId: user.id, action: "approval.cancel", entityType: "approval_request", entityId: id, summary: `${req.requestNo} cancelled` }, tx);
    return done;
  });
}

/* ───────────────────────────── Reading ───────────────────────────── */

const requester = alias(schema.users, "requester");
const decider = alias(schema.users, "decider");

function baseQuery() {
  return db()
    .select({ r: schema.approvalRequests, requestedByName: requester.name, deciderName: decider.name })
    .from(schema.approvalRequests)
    .innerJoin(requester, eq(requester.id, schema.approvalRequests.requestedBy))
    .leftJoin(decider, eq(decider.id, schema.approvalRequests.decidedBy));
}

export type ApprovalRow = Awaited<ReturnType<typeof listApprovals>>[number];

export async function listApprovals(opts: { status?: "pending" | "approved" | "rejected" | "cancelled"; requestedBy?: string; waitingFor?: string; limit?: number } = {}) {
  const where = [];
  if (opts.status) where.push(eq(schema.approvalRequests.status, opts.status));
  if (opts.requestedBy) where.push(eq(schema.approvalRequests.requestedBy, opts.requestedBy));
  if (opts.waitingFor) where.push(eq(schema.approvalRequests.status, "pending"), ne(schema.approvalRequests.requestedBy, opts.waitingFor), ne(schema.approvalRequests.preparedBy, opts.waitingFor));
  const rows = await baseQuery()
    .where(where.length ? and(...where) : undefined)
    .orderBy(desc(schema.approvalRequests.requestedAt))
    .limit(opts.limit ?? 200);
  return rows.map(({ r, requestedByName, deciderName }) => ({ ...r, label: APPROVAL_LABELS[r.documentType], requestedByName, deciderName }));
}

export async function getApproval(id: string) {
  const [row] = await baseQuery().where(eq(schema.approvalRequests.id, id)).limit(1);
  if (!row) return null;
  return { ...row.r, label: APPROVAL_LABELS[row.r.documentType], requestedByName: row.requestedByName, deciderName: row.deciderName };
}

/** Approval requests that acted on, or produced, any of these records (newest first), for the records' own pages. */
export async function approvalsForRecords(ids: string[]) {
  const wanted = ids.filter(Boolean);
  if (!wanted.length) return [];
  const rows = await baseQuery()
    .where(or(inArray(schema.approvalRequests.documentId, wanted), inArray(schema.approvalRequests.resultId, wanted)))
    .orderBy(desc(schema.approvalRequests.requestedAt));
  return rows.map(({ r, requestedByName, deciderName }) => ({ ...r, label: APPROVAL_LABELS[r.documentType], requestedByName, deciderName }));
}

export async function pendingApprovalCount(userId: string) {
  const [{ n }] = (
    await db().execute<{ n: number }>(sql`SELECT COUNT(*)::int AS n FROM approval_requests WHERE status = 'pending' AND requested_by <> ${userId} AND prepared_by <> ${userId}`)
  ).rows;
  return n;
}
