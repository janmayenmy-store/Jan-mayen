/**
 * Payment vouchers: the paperless way money leaves the business.
 *
 *   draft → submitted → approved → paid          (posted to the ledger only when paid)
 *        ↘ rejected (back to the preparer)   ↘ cancelled (before payment)   paid → void (the payment's entry reversed)
 *
 * The preparer attaches the supporting documents and submits. Someone else, within their approval limit and with
 * two-factor sign-in, approves; that approval stands in for a signature. The money is then paid at the bank, and an
 * approver or a nominated payer (never the preparer) marks it paid with the bank's reference. Only then is the supplier
 * payment or expense posted, so the books follow the bank. Salaries, statutory payments, claims and withholding tax
 * are approved where they arise and get a voucher when the payment is recorded (voucher-records.ts).
 */
import { and, asc, desc, eq, ilike, inArray, ne, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { z } from "zod";
import { db, schema, type Tx } from "@/lib/db";
import type { Role, VoucherKind, VoucherStatus } from "@/lib/db/schema";
import { can } from "@/lib/auth/rbac";
import { audit } from "@/lib/audit";
import { DomainError } from "@/lib/errors";
import { formatDate } from "@/lib/dates";
import { emailConfigured, sendEmail } from "@/lib/email";
import { optText, optUuid, reqDate } from "@/lib/form-schemas";
import { logger } from "@/lib/logger";
import { fromSen, toSen } from "@/lib/money";
import { notify } from "@/lib/notifications";
import { nextNumber } from "@/lib/sequences";
import { getSettings } from "@/lib/settings";
import { createExpenseTx } from "./accounting";
import { approvalLimitSen, eligibleApprovers } from "./approvals";
import { createSupplierPaymentTx } from "./purchasing";
import { SUPPLIER_PAYMENT_SCHEMA } from "./purchasing-schemas";
import { mainEntryId } from "./voucher-records";

export class VoucherError extends DomainError {}

export const VOUCHER_KINDS: Record<VoucherKind, string> = {
  supplier: "Supplier payment",
  expense: "Expense payment",
  salary: "Salaries",
  statutory: "Statutory payment",
  claim: "Staff claim",
  withholding: "Withholding tax",
};

export const VOUCHER_STATUSES: Record<VoucherStatus, string> = {
  draft: "Draft",
  submitted: "Waiting for approval",
  approved: "Approved – ready to pay",
  rejected: "Rejected",
  cancelled: "Cancelled",
  paid: "Paid",
  void: "Void",
};

/* ───────────────────────────── Input ───────────────────────────── */

const money = z.number().positive("Enter the amount").max(100_000_000);

export const SUPPLIER_VOUCHER_SCHEMA = z.object({
  supplierId: z.string().uuid("Choose a supplier"),
  bankAccountId: z.string().uuid("Choose the bank account to pay from"),
  plannedDate: reqDate,
  amount: money,
  note: optText(500),
  allocations: SUPPLIER_PAYMENT_SCHEMA.shape.allocations,
});

export const EXPENSE_VOUCHER_SCHEMA = z.object({
  plannedDate: reqDate,
  categoryId: z.string().uuid("Choose a category"),
  payee: z.string().trim().min(2, "Enter who is being paid").max(120),
  description: z.string().trim().min(2, "Describe the expense").max(300),
  amount: money,
  taxAmount: z.number().min(0).max(100_000_000).nullish().transform((v) => v ?? 0),
  paymentMethod: z.enum(["bank", "card", "cash"]),
  bankAccountId: optUuid,
  supplierId: optUuid,
  campaignId: optUuid,
  invoiceRef: optText(120),
  payeeBankName: optText(80),
  payeeAccountName: optText(120),
  payeeAccountNo: optText(40),
});

export type SupplierVoucherInput = z.infer<typeof SUPPLIER_VOUCHER_SCHEMA>;
export type ExpenseVoucherInput = z.infer<typeof EXPENSE_VOUCHER_SCHEMA>;
type SupplierPayload = Omit<SupplierVoucherInput, "plannedDate">;
type ExpensePayload = Omit<ExpenseVoucherInput, "plannedDate" | "payeeBankName" | "payeeAccountName" | "payeeAccountNo">;

export const PAID_SCHEMA = z.object({
  paidDate: reqDate,
  bankReference: optText(80),
});

type Who = { id: string; role: Role };
type Voucher = typeof schema.paymentVouchers.$inferSelect;
const rm = (sen: number) => `RM ${fromSen(sen)}`;

/* ───────────────────────────── Describing ───────────────────────────── */

type Described = {
  payee: string;
  supplierId: string | null;
  description: string;
  amountSen: number;
  paymentMethod: "bank" | "card" | "cash";
  bankAccountId: string | null;
  plannedDate: string;
  payload: Record<string, unknown>;
  payeeBank: { bankName: string | null; accountName: string | null; accountNo: string | null };
};

async function describeSupplier(tx: Tx, input: SupplierVoucherInput): Promise<Described> {
  const [sup] = await tx.select().from(schema.suppliers).where(eq(schema.suppliers.id, input.supplierId)).limit(1);
  if (!sup) throw new VoucherError("Supplier not found");
  const alloc = input.allocations.filter((a) => toSen(a.amount) > 0);
  const invoices = alloc.length
    ? await tx
        .select({ id: schema.supplierInvoices.id, internalNo: schema.supplierInvoices.internalNo, supplierInvoiceNo: schema.supplierInvoices.supplierInvoiceNo })
        .from(schema.supplierInvoices)
        .where(inArray(schema.supplierInvoices.id, alloc.map((a) => a.supplierInvoiceId)))
    : [];
  const labels = alloc.map((a) => {
    const inv = invoices.find((i) => i.id === a.supplierInvoiceId);
    return inv ? `${inv.supplierInvoiceNo} (${inv.internalNo})` : "invoice";
  });
  const description = input.note?.trim() || (labels.length ? `Payment of ${labels.join(", ")}` : "Advance payment to supplier");
  const { plannedDate, ...payload } = input;
  return {
    payee: sup.name,
    supplierId: sup.id,
    description,
    amountSen: toSen(input.amount),
    paymentMethod: "bank",
    bankAccountId: input.bankAccountId,
    plannedDate,
    payload: { ...payload, allocations: alloc } satisfies SupplierPayload,
    payeeBank: { bankName: sup.bankName, accountName: sup.bankAccountName, accountNo: sup.bankAccountNo },
  };
}

async function describeExpense(tx: Tx, input: ExpenseVoucherInput): Promise<Described> {
  if (input.paymentMethod !== "cash" && !input.bankAccountId) throw new VoucherError("Choose the bank or card account it will be paid from");
  let bank = { bankName: input.payeeBankName ?? null, accountName: input.payeeAccountName ?? null, accountNo: input.payeeAccountNo ?? null };
  if (input.supplierId && !bank.accountNo) {
    const [sup] = await tx.select().from(schema.suppliers).where(eq(schema.suppliers.id, input.supplierId)).limit(1);
    if (sup) bank = { bankName: sup.bankName, accountName: sup.bankAccountName, accountNo: sup.bankAccountNo };
  }
  const { plannedDate, payeeBankName: _b, payeeAccountName: _n, payeeAccountNo: _a, ...payload } = input;
  return {
    payee: input.payee,
    supplierId: input.supplierId ?? null,
    description: input.description,
    amountSen: toSen(input.amount) + toSen(input.taxAmount ?? 0),
    paymentMethod: input.paymentMethod,
    bankAccountId: input.paymentMethod === "cash" ? null : (input.bankAccountId ?? null),
    plannedDate,
    payload: payload satisfies ExpensePayload,
    payeeBank: bank,
  };
}

const describe = (tx: Tx, kind: "supplier" | "expense", raw: unknown) =>
  kind === "supplier" ? describeSupplier(tx, SUPPLIER_VOUCHER_SCHEMA.parse(raw)) : describeExpense(tx, EXPENSE_VOUCHER_SCHEMA.parse(raw));

/* ───────────────────────────── Posting ───────────────────────────── */

/** Posts the payment: the supplier payment (Dr 2000 / Cr bank, invoices marked paid) or the expense (Dr category / Cr bank). */
async function post(tx: Tx, v: Voucher, userId: string, date: string, reference: string | null) {
  if (v.kind === "supplier") {
    const p = v.payload as SupplierPayload;
    const pay = await createSupplierPaymentTx(
      tx,
      userId,
      { supplierId: p.supplierId, paymentDate: date, bankAccountId: p.bankAccountId, amount: p.amount, reference, note: `${v.voucherNo}${p.note ? `: ${p.note}` : ""}`, allocations: p.allocations },
      { voucher: false },
    );
    return { sourceType: "supplier_payment", sourceId: pay.id, entryId: await mainEntryId(tx, "supplier_payment", pay.id) };
  }
  if (v.kind === "expense") {
    const p = v.payload as ExpensePayload;
    const exp = await createExpenseTx(
      tx,
      userId,
      {
        expenseDate: date,
        categoryId: p.categoryId,
        payee: v.payee,
        description: p.description,
        amount: p.amount,
        taxAmount: p.taxAmount ?? 0,
        paymentMethod: p.paymentMethod,
        bankAccountId: p.paymentMethod === "cash" ? null : p.bankAccountId,
        supplierId: p.supplierId ?? null,
        campaignId: p.campaignId ?? null,
        reference: [v.voucherNo, p.invoiceRef, reference].filter(Boolean).join(" · "),
      },
      { voucher: false },
    );
    return { sourceType: "expense", sourceId: exp.id, entryId: await mainEntryId(tx, "expense", exp.id) };
  }
  throw new VoucherError(`${VOUCHER_KINDS[v.kind]} vouchers are recorded from their own module`);
}

class DryRunDone extends Error {}

/** Posts in a savepoint that is rolled back, so a voucher that could not be paid as it stands is refused now. */
async function checkPosting(tx: Tx, v: Voucher, userId: string, date: string) {
  await tx
    .transaction(async (sp) => {
      await post(sp, v, userId, date, null);
      throw new DryRunDone();
    })
    .catch((e: unknown) => {
      if (!(e instanceof DryRunDone)) throw e;
    });
}

/** Two vouchers for one invoice could each pass on their own and together overpay it. */
async function checkOverlap(tx: Tx, v: Voucher) {
  if (v.kind !== "supplier") return;
  const p = v.payload as SupplierPayload;
  for (const a of p.allocations) {
    const [inv] = await tx.select().from(schema.supplierInvoices).where(eq(schema.supplierInvoices.id, a.supplierInvoiceId)).limit(1);
    if (!inv) throw new VoucherError("An invoice on this voucher was not found");
    const others = (
      await tx.execute<{ voucher_no: string; amount: string }>(sql`
        SELECT v.voucher_no, (a->>'amount')::numeric AS amount
        FROM payment_vouchers v, jsonb_array_elements(v.payload->'allocations') a
        WHERE v.status IN ('submitted', 'approved') AND v.id <> ${v.id} AND a->>'supplierInvoiceId' = ${a.supplierInvoiceId}`)
    ).rows;
    if (!others.length) continue;
    const outstanding = toSen(inv.totalMyr) - toSen(inv.amountPaidMyr);
    const held = others.reduce((s, o) => s + toSen(o.amount), 0);
    if (held + toSen(a.amount) > outstanding) {
      throw new VoucherError(
        `Invoice ${inv.supplierInvoiceNo} is also on ${others.map((o) => o.voucher_no).join(", ")}, waiting to be paid. Together they would pay ${rm(held + toSen(a.amount))} against ${rm(outstanding)} owed. Cancel one, or reduce the amount.`,
      );
    }
  }
}

/* ───────────────────────────── Rules ───────────────────────────── */

/** Whether this amount needs a second person's approval under Settings → Business rules → Approvals. */
async function needsApproval(tx: Tx, amountSen: number) {
  const s = await getSettings("approvals", tx);
  return s.paymentsRequireApproval && amountSen >= toSen(s.paymentThreshold);
}

async function lock(tx: Tx, id: string) {
  const [v] = await tx.select().from(schema.paymentVouchers).where(eq(schema.paymentVouchers.id, id)).for("update").limit(1);
  if (!v) throw new VoucherError("Payment voucher not found");
  return v;
}

const supportCount = async (tx: Tx, id: string) =>
  (await tx.select({ n: sql<number>`count(*)::int` }).from(schema.voucherAttachments).where(and(eq(schema.voucherAttachments.voucherId, id), eq(schema.voucherAttachments.purpose, "support"))))[0].n;

/** Whether the user may approve or reject this voucher; the reason when not. */
export async function approveRefusal(tx: Tx | ReturnType<typeof db>, v: Pick<Voucher, "preparedBy" | "amount">, user: Who): Promise<string | null> {
  if (!can(user.role, "accounting.approve")) return "Your role cannot approve payment vouchers";
  if (v.preparedBy === user.id) return "You prepared this voucher, so someone else must approve it";
  const s = await getSettings("approvals", tx);
  const limit = approvalLimitSen(user.role, s);
  if (toSen(v.amount) > limit) return `${rm(toSen(v.amount))} is above your approval limit of ${rm(limit)}; a Director or the Super Administrator must approve it`;
  if (s.voucherApproverTwoFactor) {
    const [u] = await tx.select({ on: schema.users.totpEnabledAt }).from(schema.users).where(eq(schema.users.id, user.id)).limit(1);
    if (!u?.on) return "Approving a payment voucher stands in for your signature, so turn on two-factor sign-in first (your name, top right → Account → Two-factor sign-in)";
  }
  return null;
}

/** Whether the user may mark this approved voucher paid; the reason when not. */
export async function payRefusal(tx: Tx | ReturnType<typeof db>, v: Pick<Voucher, "preparedBy" | "approvedBy" | "amount">, user: Who): Promise<string | null> {
  if (!can(user.role, "accounting.manage")) return "Your role cannot record payments";
  // With no approval needed under the rules the preparer pays it; otherwise never the preparer.
  if (!v.approvedBy) return null;
  if (v.preparedBy === user.id) return "You prepared this voucher, so the approver or a nominated payer must mark it paid";
  const s = await getSettings("approvals", tx);
  if (s.voucherPayerRoles.includes(user.role)) return null;
  if (approvalLimitSen(user.role, s) >= toSen(v.amount)) return null;
  return "Only an approver within their limit, or a role named as payer under Settings → Business rules → Approvals, can mark this paid";
}

/* ───────────────────────────── Workflow ───────────────────────────── */

export async function createVoucher(user: Who, kind: "supplier" | "expense", raw: unknown, opts: { tx?: Tx } = {}) {
  const run = async (tx: Tx) => {
    const d = await describe(tx, kind, raw);
    const voucherNo = await nextNumber(tx, "PV");
    const [v] = await tx
      .insert(schema.paymentVouchers)
      .values({
        voucherNo,
        kind,
        status: "draft",
        payee: d.payee,
        supplierId: d.supplierId,
        description: d.description,
        amount: fromSen(d.amountSen),
        paymentMethod: d.paymentMethod,
        bankAccountId: d.bankAccountId,
        plannedDate: d.plannedDate,
        payload: d.payload,
        payeeBankName: d.payeeBank.bankName,
        payeeAccountName: d.payeeBank.accountName,
        payeeAccountNo: d.payeeBank.accountNo,
        preparedBy: user.id,
      })
      .returning();
    await audit({ userId: user.id, action: "voucher.create", entityType: "payment_voucher", entityId: v.id, summary: `${voucherNo} ${rm(d.amountSen)} to ${d.payee}` }, tx);
    return v;
  };
  return opts.tx ? run(opts.tx) : db().transaction(run);
}

export async function updateVoucher(user: Who, id: string, raw: unknown) {
  return db().transaction(async (tx) => {
    const v = await lock(tx, id);
    if (v.status !== "draft" && v.status !== "rejected") throw new VoucherError(`${v.voucherNo} is ${VOUCHER_STATUSES[v.status].toLowerCase()}, so it can no longer be changed`);
    if (v.preparedBy !== user.id) throw new VoucherError("Only the person who prepared this voucher can change it");
    if (v.kind !== "supplier" && v.kind !== "expense") throw new VoucherError("This voucher cannot be edited here");
    const d = await describe(tx, v.kind, raw);
    const [u] = await tx
      .update(schema.paymentVouchers)
      .set({
        status: "draft",
        payee: d.payee,
        supplierId: d.supplierId,
        description: d.description,
        amount: fromSen(d.amountSen),
        paymentMethod: d.paymentMethod,
        bankAccountId: d.bankAccountId,
        plannedDate: d.plannedDate,
        payload: d.payload,
        payeeBankName: d.payeeBank.bankName,
        payeeAccountName: d.payeeBank.accountName,
        payeeAccountNo: d.payeeBank.accountNo,
        updatedAt: new Date(),
      })
      .where(eq(schema.paymentVouchers.id, id))
      .returning();
    await audit({ userId: user.id, action: "voucher.update", entityType: "payment_voucher", entityId: id, summary: `${v.voucherNo} ${rm(d.amountSen)} to ${d.payee}` }, tx);
    return u;
  });
}

export async function submitVoucher(user: Who, id: string) {
  const result = await db().transaction(async (tx) => {
    const v = await lock(tx, id);
    if (v.status !== "draft" && v.status !== "rejected") throw new VoucherError(`${v.voucherNo} is ${VOUCHER_STATUSES[v.status].toLowerCase()}`);
    if (v.preparedBy !== user.id) throw new VoucherError("Only the person who prepared this voucher can submit it");
    const s = await getSettings("approvals", tx);
    if (s.voucherDocumentRequired && (await supportCount(tx, id)) === 0) {
      throw new VoucherError("Attach at least one supporting document (the supplier's invoice, quotation or receipt) before submitting");
    }
    await checkOverlap(tx, v);
    await checkPosting(tx, v, user.id, v.plannedDate ?? new Date().toISOString().slice(0, 10));
    const amountSen = toSen(v.amount);
    const needed = await needsApproval(tx, amountSen);
    const now = new Date();
    await tx
      .update(schema.paymentVouchers)
      .set(
        needed
          ? { status: "submitted", submittedAt: now, rejectedBy: null, rejectedAt: null, rejectionReason: null, updatedAt: now }
          : { status: "approved", submittedAt: now, approvedBy: null, approvedAt: now, approvalNote: "No second approval needed under the payment approval rules", updatedAt: now },
      )
      .where(eq(schema.paymentVouchers.id, id));
    await audit({ userId: user.id, action: "voucher.submit", entityType: "payment_voucher", entityId: id, summary: `${v.voucherNo} ${rm(amountSen)} to ${v.payee}${needed ? "" : " (no approval needed under the rules)"}` }, tx);
    let approvers: { id: string; name: string | null }[] = [];
    if (needed) {
      await notify({ type: "voucher_submitted", title: "Payment voucher waiting for approval", body: `${v.voucherNo}: ${v.payee} — ${rm(amountSen)}`, entityType: "payment_voucher", entityId: id, permission: "accounting.approve", dedupeKey: `voucher:${id}:submit:${now.getTime()}` }, tx);
      approvers = await eligibleApprovers(tx, amountSen, [user.id]);
    }
    return { v, needed, approvers, amountSen };
  });
  if (result.needed) await emailApprovers(result.v, result.amountSen, result.approvers.map((a) => a.id));
  const who = result.approvers.length
    ? "Another approver must approve it before it is paid."
    : "No other active user can approve this amount yet: add a Finance Manager or Director under Settings → Users.";
  return {
    status: result.needed ? ("submitted" as const) : ("approved" as const),
    message: result.needed ? `${result.v.voucherNo} sent for approval. ${who}` : `${result.v.voucherNo} needs no second approval under the rules and is ready to pay.`,
  };
}

/** Best effort: the in-app notification is the record; email only helps someone notice sooner. */
async function emailApprovers(v: Voucher, amountSen: number, userIds: string[]) {
  try {
    if (!userIds.length || !(await emailConfigured())) return;
    const users = await db().select({ email: schema.users.email }).from(schema.users).where(inArray(schema.users.id, userIds));
    const to = users.map((u) => u.email).filter(Boolean) as string[];
    if (!to.length) return;
    await sendEmail({
      to,
      subject: `Payment voucher ${v.voucherNo} waiting for your approval`,
      text: `${v.voucherNo}: ${rm(amountSen)} to ${v.payee}\n${v.description}\n\nOpen the ERP: Accounting → Payment vouchers to review the supporting documents and approve or reject it.`,
    });
  } catch (e) {
    logger.warn("voucher.email_failed", { voucher: v.voucherNo, error: (e as Error).message });
  }
}

export async function approveVoucher(user: Who, id: string, note?: string | null) {
  return db().transaction(async (tx) => {
    const v = await lock(tx, id);
    if (v.status !== "submitted") throw new VoucherError(`${v.voucherNo} is ${VOUCHER_STATUSES[v.status].toLowerCase()}, not waiting for approval`);
    const refusal = await approveRefusal(tx, v, user);
    if (refusal) throw new VoucherError(refusal);
    // Invoices may have been paid or voided since it was submitted.
    await checkOverlap(tx, v);
    await checkPosting(tx, v, v.preparedBy ?? user.id, v.plannedDate ?? new Date().toISOString().slice(0, 10));
    const now = new Date();
    await tx.update(schema.paymentVouchers).set({ status: "approved", approvedBy: user.id, approvedAt: now, approvalNote: note?.trim() || null, updatedAt: now }).where(eq(schema.paymentVouchers.id, id));
    await audit({ userId: user.id, action: "voucher.approve", entityType: "payment_voucher", entityId: id, summary: `${v.voucherNo} ${rm(toSen(v.amount))} to ${v.payee}${note?.trim() ? `: ${note.trim()}` : ""}` }, tx);
    await notify({ type: "voucher_approved", title: "Payment voucher approved – ready to pay", body: `${v.voucherNo}: ${v.payee} — ${rm(toSen(v.amount))}`, entityType: "payment_voucher", entityId: id, permission: "accounting.manage", dedupeKey: `voucher:${id}:approve:${now.getTime()}` }, tx);
    return { message: `${v.voucherNo} approved. Pay it at the bank, then mark it paid with the bank's reference.` };
  });
}

export async function rejectVoucher(user: Who, id: string, reason: string) {
  if (!reason?.trim() || reason.trim().length < 3) throw new VoucherError("Give a reason, so the preparer knows what to correct");
  return db().transaction(async (tx) => {
    const v = await lock(tx, id);
    if (v.status !== "submitted") throw new VoucherError(`${v.voucherNo} is not waiting for approval`);
    if (!can(user.role, "accounting.approve")) throw new VoucherError("Your role cannot approve or reject payment vouchers");
    if (v.preparedBy === user.id) throw new VoucherError("You prepared this voucher; cancel it instead");
    const now = new Date();
    await tx.update(schema.paymentVouchers).set({ status: "rejected", rejectedBy: user.id, rejectedAt: now, rejectionReason: reason.trim(), updatedAt: now }).where(eq(schema.paymentVouchers.id, id));
    await audit({ userId: user.id, action: "voucher.reject", entityType: "payment_voucher", entityId: id, summary: `${v.voucherNo}: ${reason.trim()}` }, tx);
    await notify({ type: "voucher_rejected", title: "Payment voucher rejected", body: `${v.voucherNo}: ${reason.trim()}`, entityType: "payment_voucher", entityId: id, permission: "accounting.manage", dedupeKey: `voucher:${id}:reject:${now.getTime()}` }, tx);
    return { message: `${v.voucherNo} rejected and returned to the preparer.` };
  });
}

export async function cancelVoucher(user: Who, id: string, reason: string) {
  if (!reason?.trim() || reason.trim().length < 3) throw new VoucherError("Give a reason for cancelling");
  return db().transaction(async (tx) => {
    const v = await lock(tx, id);
    if (!["draft", "submitted", "approved", "rejected"].includes(v.status)) throw new VoucherError(`${v.voucherNo} is ${VOUCHER_STATUSES[v.status].toLowerCase()} and cannot be cancelled${v.status === "paid" ? ": void the payment instead" : ""}`);
    if (v.preparedBy !== user.id && !can(user.role, "accounting.approve")) throw new VoucherError("Only the preparer or an approver can cancel this voucher");
    const now = new Date();
    await tx.update(schema.paymentVouchers).set({ status: "cancelled", cancelledBy: user.id, cancelledAt: now, cancelReason: reason.trim(), updatedAt: now }).where(eq(schema.paymentVouchers.id, id));
    await audit({ userId: user.id, action: "voucher.cancel", entityType: "payment_voucher", entityId: id, summary: `${v.voucherNo}: ${reason.trim()}` }, tx);
    return { message: `${v.voucherNo} cancelled. Nothing was posted.` };
  });
}

/** Records that the money has left the bank, and only now posts the payment. */
export async function markVoucherPaid(user: Who, id: string, raw: unknown) {
  const input = PAID_SCHEMA.parse(raw);
  return db().transaction(async (tx) => {
    const v = await lock(tx, id);
    if (v.status !== "approved") throw new VoucherError(v.status === "paid" ? `${v.voucherNo} is already paid` : `${v.voucherNo} must be approved before it is paid`);
    const refusal = await payRefusal(tx, v, user);
    if (refusal) throw new VoucherError(refusal);
    if (v.paymentMethod === "bank" && !input.bankReference) throw new VoucherError("Enter the bank's transfer reference, so the payment can be matched to the bank statement");
    const today = new Date().toISOString().slice(0, 10);
    if (input.paidDate > today) throw new VoucherError("The payment date cannot be in the future: mark it paid once the money has left the bank");
    const posted = await post(tx, v, user.id, input.paidDate, input.bankReference ?? null);
    const now = new Date();
    await tx
      .update(schema.paymentVouchers)
      .set({ status: "paid", paidDate: input.paidDate, bankReference: input.bankReference ?? null, paidBy: user.id, paidAt: now, sourceType: posted.sourceType, sourceId: posted.sourceId, journalEntryId: posted.entryId, updatedAt: now })
      .where(eq(schema.paymentVouchers.id, id));
    await audit({ userId: user.id, action: "voucher.pay", entityType: "payment_voucher", entityId: id, summary: `${v.voucherNo} ${rm(toSen(v.amount))} paid on ${input.paidDate}${input.bankReference ? ` (ref ${input.bankReference})` : ""}` }, tx);
    return { message: `${v.voucherNo} marked paid and posted.` };
  });
}

/** A paid supplier or expense voucher is voided by voiding the payment it posted; returns what to void. */
export async function voidTarget(id: string) {
  const [v] = await db().select().from(schema.paymentVouchers).where(eq(schema.paymentVouchers.id, id)).limit(1);
  if (!v) throw new VoucherError("Payment voucher not found");
  if (v.status !== "paid") throw new VoucherError(`${v.voucherNo} is not paid${v.status === "void" ? ": it is already void" : ""}`);
  if (v.sourceType === "supplier_payment") return { type: "supplier_payment_void" as const, id: v.sourceId!, voucher: v };
  if (v.sourceType === "expense") return { type: "expense_void" as const, id: v.sourceId!, voucher: v };
  throw new VoucherError(`Correct this payment where it was recorded (${VOUCHER_KINDS[v.kind]}); its voucher follows`);
}

/* ───────────────────────────── Attachments ───────────────────────────── */

export const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;
const MAX_ATTACHMENTS = 20;

/** The file's own first bytes decide what it is; the browser's claimed type is ignored. */
export function sniffType(data: Buffer): "application/pdf" | "image/png" | "image/jpeg" | null {
  if (data.length >= 5 && data.subarray(0, 5).toString("latin1") === "%PDF-") return "application/pdf";
  if (data.length >= 8 && data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return "image/jpeg";
  return null;
}

const cleanName = (name: string) => (name.replace(/[\\/\0-\x1f"<>|:*?]/g, "_").trim().slice(-120) || "document");

export async function addAttachment(user: Who, voucherId: string, file: { purpose: "support" | "proof"; filename: string; data: Buffer }) {
  if (file.data.length === 0) throw new VoucherError("The file is empty");
  if (file.data.length > MAX_ATTACHMENT_BYTES) throw new VoucherError("Files must be 10 MB or smaller");
  const contentType = sniffType(file.data);
  if (!contentType) throw new VoucherError("Attach a PDF, JPG or PNG file");
  return db().transaction(async (tx) => {
    const v = await lock(tx, voucherId);
    if (file.purpose === "support") {
      if (v.status !== "draft" && v.status !== "rejected") throw new VoucherError("Supporting documents are added before the voucher is submitted");
    } else if (v.status !== "approved" && v.status !== "paid") {
      throw new VoucherError("The bank's confirmation is added once the voucher is approved");
    }
    const [{ n }] = await tx.select({ n: sql<number>`count(*)::int` }).from(schema.voucherAttachments).where(eq(schema.voucherAttachments.voucherId, voucherId));
    if (n >= MAX_ATTACHMENTS) throw new VoucherError(`A voucher holds up to ${MAX_ATTACHMENTS} files`);
    const filename = cleanName(file.filename);
    const [a] = await tx
      .insert(schema.voucherAttachments)
      .values({ voucherId, purpose: file.purpose, filename, contentType, sizeBytes: file.data.length, data: file.data, uploadedBy: user.id })
      .returning({ id: schema.voucherAttachments.id });
    await audit({ userId: user.id, action: "voucher.attach", entityType: "payment_voucher", entityId: voucherId, summary: `${v.voucherNo}: ${file.purpose === "proof" ? "bank confirmation" : "supporting document"} ${filename}` }, tx);
    return { id: a.id, message: `${filename} attached.` };
  });
}

export async function removeAttachment(user: Who, attachmentId: string) {
  return db().transaction(async (tx) => {
    const [a] = await tx
      .select({ id: schema.voucherAttachments.id, voucherId: schema.voucherAttachments.voucherId, purpose: schema.voucherAttachments.purpose, filename: schema.voucherAttachments.filename, uploadedBy: schema.voucherAttachments.uploadedBy })
      .from(schema.voucherAttachments)
      .where(eq(schema.voucherAttachments.id, attachmentId))
      .limit(1);
    if (!a) throw new VoucherError("Attachment not found");
    const v = await lock(tx, a.voucherId);
    const open = a.purpose === "support" ? v.status === "draft" || v.status === "rejected" : v.status === "approved";
    if (!open) throw new VoucherError("Documents on a submitted or paid voucher are kept as its record");
    if (a.uploadedBy !== user.id && v.preparedBy !== user.id) throw new VoucherError("Only the person who attached it, or the preparer, can remove it");
    await tx.delete(schema.voucherAttachments).where(eq(schema.voucherAttachments.id, attachmentId));
    await audit({ userId: user.id, action: "voucher.detach", entityType: "payment_voucher", entityId: v.id, summary: `${v.voucherNo}: removed ${a.filename}` }, tx);
    return { message: `${a.filename} removed.` };
  });
}

export async function getAttachment(attachmentId: string) {
  const [a] = await db().select().from(schema.voucherAttachments).where(eq(schema.voucherAttachments.id, attachmentId)).limit(1);
  return a ?? null;
}

/* ───────────────────────────── Reading ───────────────────────────── */

const preparer = alias(schema.users, "preparer");
const approver = alias(schema.users, "approver");
const payer = alias(schema.users, "payer");

const reconciledSql = sql<string | null>`(SELECT MIN(s.matched_at)::text FROM bank_statement_lines s JOIN journal_lines l ON l.id = s.matched_journal_line_id WHERE l.journal_entry_id = ${schema.paymentVouchers.journalEntryId})`;

export type VoucherFilters = { status?: string; kind?: string; from?: string; to?: string; q?: string; limit?: number };

export async function listVouchers(f: VoucherFilters = {}) {
  const conds = [];
  if (f.status === "open") conds.push(inArray(schema.paymentVouchers.status, ["draft", "submitted", "approved", "rejected"]));
  else if (f.status && f.status in VOUCHER_STATUSES) conds.push(eq(schema.paymentVouchers.status, f.status as VoucherStatus));
  if (f.kind && f.kind in VOUCHER_KINDS) conds.push(eq(schema.paymentVouchers.kind, f.kind as VoucherKind));
  const day = sql`COALESCE(${schema.paymentVouchers.paidDate}, ${schema.paymentVouchers.plannedDate}, ${schema.paymentVouchers.createdAt}::date)`;
  if (f.from) conds.push(sql`${day} >= ${f.from}`);
  if (f.to) conds.push(sql`${day} <= ${f.to}`);
  if (f.q?.trim()) {
    const q = `%${f.q.trim()}%`;
    conds.push(or(ilike(schema.paymentVouchers.voucherNo, q), ilike(schema.paymentVouchers.payee, q), ilike(schema.paymentVouchers.description, q), ilike(schema.paymentVouchers.bankReference, q))!);
  }
  return db()
    .select({
      v: schema.paymentVouchers,
      preparedByName: preparer.name,
      approvedByName: approver.name,
      paidByName: payer.name,
      bankName: schema.bankAccounts.name,
      reconciledAt: reconciledSql,
      attachments: sql<number>`(SELECT count(*)::int FROM voucher_attachments a WHERE a.voucher_id = ${schema.paymentVouchers.id})`,
    })
    .from(schema.paymentVouchers)
    .leftJoin(preparer, eq(preparer.id, schema.paymentVouchers.preparedBy))
    .leftJoin(approver, eq(approver.id, schema.paymentVouchers.approvedBy))
    .leftJoin(payer, eq(payer.id, schema.paymentVouchers.paidBy))
    .leftJoin(schema.bankAccounts, eq(schema.bankAccounts.id, schema.paymentVouchers.bankAccountId))
    .where(conds.length ? and(...conds) : undefined)
    .orderBy(desc(schema.paymentVouchers.createdAt))
    .limit(f.limit ?? 500);
}

export async function voucherCounts() {
  const rows = await db().select({ status: schema.paymentVouchers.status, n: sql<number>`count(*)::int`, total: sql<string>`COALESCE(SUM(${schema.paymentVouchers.amount}),0)` }).from(schema.paymentVouchers).groupBy(schema.paymentVouchers.status);
  return Object.fromEntries(rows.map((r) => [r.status, { n: r.n, total: Number(r.total) }])) as Partial<Record<VoucherStatus, { n: number; total: number }>>;
}

/** Submitted vouchers this user could approve (not their own). */
export async function vouchersAwaiting(userId: string) {
  return db()
    .select({ id: schema.paymentVouchers.id, voucherNo: schema.paymentVouchers.voucherNo, payee: schema.paymentVouchers.payee, amount: schema.paymentVouchers.amount, submittedAt: schema.paymentVouchers.submittedAt })
    .from(schema.paymentVouchers)
    .where(and(eq(schema.paymentVouchers.status, "submitted"), or(sql`${schema.paymentVouchers.preparedBy} IS NULL`, ne(schema.paymentVouchers.preparedBy, userId))))
    .orderBy(asc(schema.paymentVouchers.submittedAt));
}

export async function getVoucher(id: string) {
  if (!z.string().uuid().safeParse(id).success) return null;
  const rejecter = alias(schema.users, "rejecter");
  const [row] = await db()
    .select({
      v: schema.paymentVouchers,
      preparedByName: preparer.name,
      approvedByName: approver.name,
      paidByName: payer.name,
      rejectedByName: rejecter.name,
      bankName: schema.bankAccounts.name,
      bankMasked: schema.bankAccounts.accountNoMasked,
      bankLedger: schema.accounts.code,
      entryNo: schema.journalEntries.entryNo,
      reconciledAt: reconciledSql,
    })
    .from(schema.paymentVouchers)
    .leftJoin(preparer, eq(preparer.id, schema.paymentVouchers.preparedBy))
    .leftJoin(approver, eq(approver.id, schema.paymentVouchers.approvedBy))
    .leftJoin(payer, eq(payer.id, schema.paymentVouchers.paidBy))
    .leftJoin(rejecter, eq(rejecter.id, schema.paymentVouchers.rejectedBy))
    .leftJoin(schema.bankAccounts, eq(schema.bankAccounts.id, schema.paymentVouchers.bankAccountId))
    .leftJoin(schema.accounts, eq(schema.accounts.id, schema.bankAccounts.accountId))
    .leftJoin(schema.journalEntries, eq(schema.journalEntries.id, schema.paymentVouchers.journalEntryId))
    .where(eq(schema.paymentVouchers.id, id))
    .limit(1);
  if (!row) return null;
  const v = row.v;
  const attachments = await db()
    .select({ id: schema.voucherAttachments.id, purpose: schema.voucherAttachments.purpose, filename: schema.voucherAttachments.filename, contentType: schema.voucherAttachments.contentType, sizeBytes: schema.voucherAttachments.sizeBytes, createdAt: schema.voucherAttachments.createdAt, uploadedBy: schema.voucherAttachments.uploadedBy, uploadedByName: schema.users.name })
    .from(schema.voucherAttachments)
    .leftJoin(schema.users, eq(schema.users.id, schema.voucherAttachments.uploadedBy))
    .where(eq(schema.voucherAttachments.voucherId, id))
    .orderBy(asc(schema.voucherAttachments.createdAt));
  const history = await db()
    .select({ at: schema.auditLogs.createdAt, action: schema.auditLogs.action, summary: schema.auditLogs.summary, who: schema.users.name })
    .from(schema.auditLogs)
    .leftJoin(schema.users, eq(schema.users.id, schema.auditLogs.userId))
    .where(and(eq(schema.auditLogs.entityType, "payment_voucher"), eq(schema.auditLogs.entityId, id)))
    .orderBy(asc(schema.auditLogs.createdAt), asc(schema.auditLogs.id));
  return { ...row, attachments, history, lines: await voucherLines(v) };
}

export type VoucherLine = { label: string; reference?: string | null; account: string; amount: number; href?: string };

/** What the voucher pays and the accounts it is charged to: Dr these, Cr the bank. */
async function voucherLines(v: Voucher): Promise<VoucherLine[]> {
  if (v.kind === "supplier") {
    // Paid: the allocations recorded; not yet: the ones planned.
    const planned = ((v.payload as SupplierPayload | null)?.allocations ?? []).map((a) => ({ id: a.supplierInvoiceId, amount: a.amount }));
    const paid =
      v.status === "paid" || v.status === "void"
        ? v.sourceType === "supplier_payment" && v.sourceId
          ? (
              await db().execute<{ id: string; amount: string }>(sql`SELECT supplier_invoice_id AS id, amount_myr AS amount FROM supplier_payment_allocations WHERE payment_id = ${v.sourceId}::uuid`)
            ).rows.map((r) => ({ id: r.id, amount: Number(r.amount) }))
          : []
        : planned;
    const ids = paid.map((p) => p.id);
    const invoices = ids.length
      ? await db().select({ id: schema.supplierInvoices.id, internalNo: schema.supplierInvoices.internalNo, no: schema.supplierInvoices.supplierInvoiceNo, date: schema.supplierInvoices.invoiceDate }).from(schema.supplierInvoices).where(inArray(schema.supplierInvoices.id, ids))
      : [];
    const lines: VoucherLine[] = paid.map((p) => {
      const inv = invoices.find((i) => i.id === p.id);
      return { label: inv ? `Invoice ${inv.no}` : "Invoice", reference: inv ? `${inv.internalNo} · dated ${formatDate(inv.date)}` : null, account: "2000 Accounts payable", amount: p.amount, href: inv ? `/purchasing/invoices/${inv.id}` : undefined };
    });
    const rest = Math.round((Number(v.amount) - lines.reduce((s, l) => s + l.amount, 0)) * 100) / 100;
    if (rest > 0) lines.push({ label: "Not yet matched to an invoice (advance)", account: "2000 Accounts payable", amount: rest });
    return lines;
  }
  if (v.kind === "expense") {
    const p = v.payload as ExpensePayload | null;
    if (p?.categoryId) {
      const [cat] = await db().select({ name: schema.expenseCategories.name, code: schema.accounts.code, account: schema.accounts.name }).from(schema.expenseCategories).innerJoin(schema.accounts, eq(schema.accounts.id, schema.expenseCategories.accountId)).where(eq(schema.expenseCategories.id, p.categoryId)).limit(1);
      return [{ label: `${cat?.name ?? "Expense"}: ${p.description}`, reference: p.invoiceRef ?? null, account: cat ? `${cat.code} ${cat.account}` : "", amount: Number(v.amount) }];
    }
  }
  // Recorded where it arose: the debit side of its entry.
  if (v.journalEntryId) {
    const rows = (
      await db().execute<{ code: string; name: string; debit: string; description: string | null }>(sql`
        SELECT a.code, a.name, l.debit, l.description FROM journal_lines l JOIN accounts a ON a.id = l.account_id
        WHERE l.journal_entry_id = ${v.journalEntryId}::uuid AND l.debit > 0 ORDER BY a.code`)
    ).rows;
    return rows.map((r) => ({ label: r.description || v.description, account: `${r.code} ${r.name}`, amount: Number(r.debit) }));
  }
  return [{ label: v.description, account: "", amount: Number(v.amount) }];
}

/** Where to correct a voucher recorded directly in its own module. */
export function sourceHref(v: Pick<Voucher, "sourceType" | "sourceId" | "journalEntryId">) {
  switch (v.sourceType) {
    case "supplier_payment":
      return `/purchasing/payments`;
    case "expense":
      return `/accounting/expenses`;
    case "payroll_salary":
    case "payroll_remittance":
      return `/hr/payroll`;
    case "claim_payment":
      return `/hr/claims`;
    case "withholding_remittance":
      return `/accounting/withholding`;
    default:
      return v.journalEntryId ? `/accounting/journal/${v.journalEntryId}` : null;
  }
}

/* ───────────────────────────── Register export ───────────────────────────── */

export function voucherRegisterDoc(rows: Awaited<ReturnType<typeof listVouchers>>, period: string): import("@/lib/export").ReportDoc {
  const sum = (s: VoucherStatus[]) => rows.filter((r) => s.includes(r.v.status)).reduce((a, r) => a + Number(r.v.amount), 0);
  return {
    title: "Payment voucher register",
    subtitle: period,
    meta: [{ label: "Generated", value: new Date().toISOString().replace("T", " ").slice(0, 16) + " UTC" }],
    kpis: [
      { label: "Paid", value: sum(["paid"]), format: "money" },
      { label: "Approved, not yet paid", value: sum(["approved"]), format: "money" },
      { label: "Waiting for approval", value: sum(["submitted"]), format: "money" },
    ],
    sheets: [
      {
        name: "Vouchers",
        columns: [
          { key: "no", label: "Voucher" },
          { key: "status", label: "Status" },
          { key: "kind", label: "Type" },
          { key: "payee", label: "Payee" },
          { key: "description", label: "Details" },
          { key: "amount", label: "Amount (RM)", format: "money" },
          { key: "planned", label: "Planned", format: "date" },
          { key: "paid", label: "Paid on", format: "date" },
          { key: "bank", label: "Paid from" },
          { key: "ref", label: "Bank reference" },
          { key: "preparedBy", label: "Prepared by" },
          { key: "approvedBy", label: "Approved by" },
          { key: "paidBy", label: "Paid by" },
          { key: "reconciled", label: "Reconciled" },
          { key: "docs", label: "Documents", format: "integer" },
        ],
        rows: rows.map((r) => ({
          no: r.v.voucherNo,
          status: VOUCHER_STATUSES[r.v.status],
          kind: VOUCHER_KINDS[r.v.kind],
          payee: r.v.payee,
          description: r.v.description,
          amount: Number(r.v.amount),
          planned: r.v.plannedDate,
          paid: r.v.paidDate,
          bank: r.v.paymentMethod === "cash" ? "Cash" : (r.bankName ?? ""),
          ref: r.v.bankReference ?? "",
          preparedBy: r.preparedByName ?? "",
          approvedBy: r.approvedByName ?? (r.v.recordedDirectly ? "Recorded directly" : ""),
          paidBy: r.paidByName ?? "",
          reconciled: r.reconciledAt ? r.reconciledAt.slice(0, 10) : "",
          docs: r.attachments,
        })),
      },
    ],
    notes: ["Vouchers marked “Recorded directly” were paid where they arose (petty cash, payroll, claims, withholding tax) or before payment vouchers were used; their approval is in that module."],
  };
}
