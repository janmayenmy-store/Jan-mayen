/**
 * Vouchers for payments recorded where they arise (petty-cash expenses, salaries, statutory payments, staff claims,
 * withholding tax, and supplier payments approved before vouchers existed). Each gets a PV number in the same register
 * as prepared vouchers, so every payment out of the business has one. Kept apart from vouchers.ts so the posting
 * services can call it without importing the voucher workflow.
 */
import { and, eq, sql } from "drizzle-orm";
import { schema, type Tx } from "@/lib/db";
import type { VoucherKind } from "@/lib/db/schema";
import { fromSen } from "@/lib/money";
import { nextNumber } from "@/lib/sequences";

export type DirectVoucher = {
  kind: VoucherKind;
  payee: string;
  supplierId?: string | null;
  description: string;
  amountSen: number;
  paymentMethod?: "bank" | "cash" | "card";
  bankAccountId?: string | null;
  paidDate: string;
  bankReference?: string | null;
  journalEntryId?: string | null;
  sourceType: string;
  sourceId: string;
  userId: string | null;
  /** Who approved the payment where it arose: the payroll run's or the claim's approver. */
  approvedBy?: string | null;
  approvedAt?: Date | null;
  payeeBank?: { bankName?: string | null; accountName?: string | null; accountNo?: string | null } | null;
};

export async function recordDirectVoucher(tx: Tx, v: DirectVoucher) {
  if (v.amountSen <= 0) return null;
  const voucherNo = await nextNumber(tx, "PV");
  const now = new Date();
  const [row] = await tx
    .insert(schema.paymentVouchers)
    .values({
      voucherNo,
      kind: v.kind,
      status: "paid",
      payee: v.payee,
      supplierId: v.supplierId ?? null,
      description: v.description,
      amount: fromSen(v.amountSen),
      paymentMethod: v.paymentMethod ?? "bank",
      bankAccountId: v.bankAccountId ?? null,
      plannedDate: v.paidDate,
      paidDate: v.paidDate,
      bankReference: v.bankReference ?? null,
      payeeBankName: v.payeeBank?.bankName ?? null,
      payeeAccountName: v.payeeBank?.accountName ?? null,
      payeeAccountNo: v.payeeBank?.accountNo ?? null,
      journalEntryId: v.journalEntryId ?? null,
      sourceType: v.sourceType,
      sourceId: v.sourceId,
      recordedDirectly: true,
      preparedBy: v.userId,
      approvedBy: v.approvedBy ?? null,
      approvedAt: v.approvedAt ?? null,
      paidBy: v.userId,
      paidAt: now,
    })
    .onConflictDoNothing({ target: [schema.paymentVouchers.sourceType, schema.paymentVouchers.sourceId] })
    .returning();
  return row ?? null;
}

/** The first posted entry of a document, which is the one that took the money out of the bank. */
export async function mainEntryId(tx: Tx, sourceType: string, sourceId: string) {
  const [je] = await tx
    .select({ id: schema.journalEntries.id })
    .from(schema.journalEntries)
    .where(and(eq(schema.journalEntries.sourceType, sourceType), eq(schema.journalEntries.sourceId, sourceId), sql`${schema.journalEntries.reversalOfId} IS NULL`))
    .orderBy(schema.journalEntries.createdAt)
    .limit(1);
  return je?.id ?? null;
}
