/**
 * What an approval request asks for, in the words an approver needs: accounts and suppliers by name, the lines
 * of a journal, the invoices a payment settles, and a link to the record a void or reversal acts on.
 */
import { inArray } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { ApprovalType } from "@/lib/db/schema";
import { toSen } from "@/lib/money";

export type ApprovalField = { label: string; value: string; href?: string };
export type ApprovalLines = { columns: { key: string; label: string; money?: boolean }[]; rows: Record<string, string | number | null>[] };
export type ApprovalView = { fields: ApprovalField[]; lines?: ApprovalLines; record?: { label: string; href: string } };

type P = Record<string, unknown>;
const str = (v: unknown) => (v === null || v === undefined || v === "" ? "" : String(v));
const num = (v: unknown) => Number(v ?? 0) || 0;

async function namesById(table: typeof schema.suppliers | typeof schema.bankAccounts | typeof schema.expenseCategories | typeof schema.customers, ids: unknown[]) {
  const wanted = [...new Set(ids.filter((x): x is string => typeof x === "string" && x.length > 0))];
  if (!wanted.length) return new Map<string, string>();
  const rows = await db().select().from(table).where(inArray(table.id, wanted));
  return new Map(rows.map((r) => [r.id, "name" in r && r.name ? String(r.name) : "email" in r && r.email ? String(r.email) : r.id]));
}

const PAYMENT_METHODS: Record<string, string> = { bank: "Bank transfer", card: "Card", cash: "Cash", unpaid: "Not yet paid" };

export async function approvalView(type: ApprovalType, payload: P, documentId: string | null): Promise<ApprovalView> {
  switch (type) {
    case "manual_journal": {
      const lines = (payload.lines as P[]) ?? [];
      const codes = [...new Set(lines.map((l) => str(l.accountCode)))];
      const accounts = codes.length ? await db().select({ code: schema.accounts.code, name: schema.accounts.name }).from(schema.accounts).where(inArray(schema.accounts.code, codes)) : [];
      const accName = new Map(accounts.map((a) => [a.code, a.name]));
      const suppliers = await namesById(schema.suppliers, lines.map((l) => l.supplierId));
      const customers = await namesById(schema.customers, lines.map((l) => l.customerId));
      return {
        fields: [
          { label: "Entry date", value: str(payload.date) },
          { label: "Description", value: str(payload.description) },
          ...(payload.controlReason ? [{ label: "Reason for adjusting payables or receivables", value: str(payload.controlReason) }] : []),
        ],
        lines: {
          columns: [
            { key: "account", label: "Account" },
            { key: "memo", label: "Memo" },
            { key: "debit", label: "Debit", money: true },
            { key: "credit", label: "Credit", money: true },
          ],
          rows: lines.map((l) => ({
            account: `${str(l.accountCode)} ${accName.get(str(l.accountCode)) ?? "(unknown account)"}`,
            memo: [str(l.description), l.supplierId ? `Supplier: ${suppliers.get(str(l.supplierId)) ?? "?"}` : "", l.customerId ? `Customer: ${customers.get(str(l.customerId)) ?? "?"}` : ""].filter(Boolean).join(" · "),
            debit: num(l.debit) || null,
            credit: num(l.credit) || null,
          })),
        },
      };
    }
    case "journal_reversal": {
      const id = str(payload.entryId);
      return { fields: [{ label: "Reversal dated", value: str(payload.date) }, { label: "Reason", value: str(payload.reason) }], record: { label: "Journal entry to reverse", href: `/accounting/journal/${id}` } };
    }
    case "expense": {
      const [cats, banks, suppliers] = await Promise.all([namesById(schema.expenseCategories, [payload.categoryId]), namesById(schema.bankAccounts, [payload.bankAccountId]), namesById(schema.suppliers, [payload.supplierId])]);
      const total = (toSen(num(payload.amount)) + toSen(num(payload.taxAmount))) / 100;
      return {
        fields: [
          { label: "Expense date", value: str(payload.expenseDate) },
          { label: "Category", value: cats.get(str(payload.categoryId)) ?? "(unknown category)" },
          { label: "Description", value: str(payload.description) },
          ...(payload.payee ? [{ label: "Payee", value: str(payload.payee) }] : []),
          { label: "Amount before tax", value: `RM ${num(payload.amount).toFixed(2)}` },
          { label: "Tax", value: `RM ${num(payload.taxAmount).toFixed(2)}` },
          { label: "Total", value: `RM ${total.toFixed(2)}` },
          { label: "Paid by", value: PAYMENT_METHODS[str(payload.paymentMethod)] ?? str(payload.paymentMethod) },
          ...(payload.bankAccountId ? [{ label: "Paid from", value: banks.get(str(payload.bankAccountId)) ?? "?" }] : []),
          ...(payload.supplierId ? [{ label: "Supplier", value: suppliers.get(str(payload.supplierId)) ?? "?", href: `/suppliers/${str(payload.supplierId)}` }] : []),
          ...(payload.reference ? [{ label: "Reference", value: str(payload.reference) }] : []),
        ],
      };
    }
    case "supplier_payment": {
      const allocations = (payload.allocations as P[]) ?? [];
      const [suppliers, banks] = await Promise.all([namesById(schema.suppliers, [payload.supplierId]), namesById(schema.bankAccounts, [payload.bankAccountId])]);
      const ids = allocations.map((a) => str(a.supplierInvoiceId)).filter(Boolean);
      const invoices = ids.length ? await db().select().from(schema.supplierInvoices).where(inArray(schema.supplierInvoices.id, ids)) : [];
      const inv = new Map(invoices.map((i) => [i.id, i]));
      const allocated = allocations.reduce((a, x) => a + toSen(num(x.amount)), 0);
      return {
        fields: [
          { label: "Supplier", value: suppliers.get(str(payload.supplierId)) ?? "?", href: `/suppliers/${str(payload.supplierId)}` },
          { label: "Payment date", value: str(payload.paymentDate) },
          { label: "Paid from", value: banks.get(str(payload.bankAccountId)) ?? "?" },
          { label: "Amount", value: `RM ${num(payload.amount).toFixed(2)}` },
          { label: "Left unallocated (advance)", value: `RM ${((toSen(num(payload.amount)) - allocated) / 100).toFixed(2)}` },
          ...(payload.reference ? [{ label: "Reference", value: str(payload.reference) }] : []),
          ...(payload.note ? [{ label: "Note", value: str(payload.note) }] : []),
        ],
        lines: allocations.length
          ? {
              columns: [
                { key: "invoice", label: "Invoice" },
                { key: "outstanding", label: "Outstanding now", money: true },
                { key: "amount", label: "Paid against it", money: true },
              ],
              rows: allocations.map((a) => {
                const i = inv.get(str(a.supplierInvoiceId));
                return {
                  invoice: i ? `${i.internalNo} (${i.supplierInvoiceNo})${a.settle ? " — settles in full" : ""}` : "(invoice not found)",
                  outstanding: i ? (toSen(i.totalMyr) - toSen(i.amountPaidMyr)) / 100 : null,
                  amount: num(a.amount),
                };
              }),
            }
          : undefined,
      };
    }
    case "supplier_invoice":
      return { fields: [], record: { label: "Draft supplier invoice to post", href: `/purchasing/invoices/${documentId}` } };
    case "supplier_invoice_void":
      return { fields: [{ label: "Reason", value: str(payload.reason) }], record: { label: "Supplier invoice to void", href: `/purchasing/invoices/${documentId}` } };
    case "supplier_payment_void": {
      const [pay] = documentId ? await db().select().from(schema.supplierPayments).where(inArray(schema.supplierPayments.id, [documentId])) : [];
      return {
        fields: [{ label: "Reason", value: str(payload.reason) }, ...(pay ? [{ label: "Payment date", value: str(pay.paymentDate) }, { label: "Reference", value: str(pay.reference) }] : [])],
        record: { label: `Supplier payment ${pay?.paymentNo ?? ""} to void`, href: pay ? `/purchasing/payments?supplier=${pay.supplierId}` : "/purchasing/payments" },
      };
    }
    case "expense_void": {
      const [exp] = documentId ? await db().select({ no: schema.expenses.expenseNo }).from(schema.expenses).where(inArray(schema.expenses.id, [documentId])) : [];
      return { fields: [{ label: "Reason", value: str(payload.reason) }], record: { label: `Expense ${exp?.no ?? ""} to void`.replace("  ", " "), href: `/accounting/expenses?q=${encodeURIComponent(exp?.no ?? "")}` } };
    }
  }
}

/** Page of the record an approved request posted. Payments have no page of their own: their supplier's list. */
export function resultHref(type: string | null, id: string | null, ref: string | null, payload?: Record<string, unknown>): string | null {
  if (!type || !id) return null;
  if (type === "journal_entry") return `/accounting/journal/${id}`;
  if (type === "expense") return `/accounting/expenses?q=${encodeURIComponent(ref ?? "")}`;
  if (type === "supplier_invoice") return `/purchasing/invoices/${id}`;
  if (type === "supplier_payment") return payload?.supplierId ? `/purchasing/payments?supplier=${String(payload.supplierId)}` : "/purchasing/payments";
  return null;
}
