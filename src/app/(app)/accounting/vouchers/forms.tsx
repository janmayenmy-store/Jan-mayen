import { asc, eq, sql } from "drizzle-orm";
import { EntityForm, type FieldDef, type FormValues } from "@/components/forms/entity-form";
import { Notice } from "@/components/ui";
import { db, schema } from "@/lib/db";
import { localDate } from "@/lib/dates";
import { bankAccountOptions, expenseCategoryOptions } from "@/lib/services/accounting-queries";
import { openInvoices, supplierOptions } from "@/lib/services/purchasing-queries";
import { PaymentForm, type SupplierVoucherValues } from "../../purchasing/payments/new/payment-form";

/** The supplier payment voucher form: the amount allocated across the supplier's open invoices. */
export async function SupplierVoucherForm({ voucherId, initial, supplier, invoice }: { voucherId?: string; initial?: SupplierVoucherValues; supplier?: string; invoice?: string }) {
  const [suppliers, banks, invoices] = await Promise.all([
    supplierOptions(false),
    db()
      .select({ value: schema.bankAccounts.id, name: schema.bankAccounts.name, masked: schema.bankAccounts.accountNoMasked })
      .from(schema.bankAccounts)
      .where(eq(schema.bankAccounts.isActive, true))
      .orderBy(asc(schema.bankAccounts.name)),
    openInvoices(),
  ]);
  if (banks.length === 0)
    return (
      <Notice tone="caution" title="No bank account">
        Add a bank account under Accounting → Bank before preparing payments.
      </Notice>
    );
  return (
    <PaymentForm
      suppliers={suppliers.map((s) => ({ value: s.value, label: s.label }))}
      banks={banks.map((b) => ({ value: b.value, label: b.masked ? `${b.name} (${b.masked})` : b.name }))}
      invoices={invoices.map((i) => ({ id: i.id, supplierId: i.supplier_id, internalNo: i.internal_no, supplierInvoiceNo: i.supplier_invoice_no, dueDate: i.due_date, outstanding: Number(i.outstanding), currency: i.currency, foreignTotal: Number(i.total) }))}
      initialSupplier={supplier}
      initialInvoice={invoice}
      today={localDate()}
      voucherId={voucherId}
      initial={initial}
    />
  );
}

/** The expense payment voucher form: a bill paid straight from the bank, by card or in cash, approved first. */
export async function ExpenseVoucherForm({ voucherId, initial }: { voucherId?: string; initial?: FormValues }) {
  const [categories, banks, suppliers, campaigns] = await Promise.all([
    expenseCategoryOptions(),
    bankAccountOptions(),
    supplierOptions(),
    db()
      .execute(sql`SELECT id, code, name FROM campaigns WHERE status IN ('planned', 'active', 'completed') ORDER BY start_date DESC LIMIT 200`)
      .then((r) => (r.rows as { id: string; code: string; name: string }[]).map((c) => ({ value: c.id, label: `${c.name} (${c.code})` }))),
  ]);
  const fields: FieldDef[] = [
    { name: "payee", label: "Pay to", required: true, placeholder: "Who is being paid" },
    { name: "plannedDate", label: "Planned payment date", type: "date", required: true, hint: "The expense is posted on the date it is actually paid" },
    { name: "categoryId", label: "Category", type: "select", required: true, options: categories.map((c) => ({ value: c.value, label: `${c.label}${c.isMarketing ? " · marketing" : ""}` })) },
    { name: "invoiceRef", label: "Bill or invoice no.", placeholder: "As on the supporting document" },
    { name: "description", label: "Description", required: true, span: 2, placeholder: "e.g. Office rent, January" },
    { name: "amount", label: "Amount excluding tax (RM)", type: "money", required: true },
    { name: "taxAmount", label: "Tax charged (RM)", type: "money", hint: "SST or service tax on the bill; part of the cost because it is not recoverable" },
    {
      name: "paymentMethod",
      label: "Pay by",
      type: "select",
      required: true,
      options: [
        { value: "bank", label: "Bank transfer" },
        { value: "card", label: "Card (choose the account it is paid from)" },
        { value: "cash", label: "Cash" },
      ],
    },
    { name: "bankAccountId", label: "Pay from", type: "select", options: banks, hint: "Required for bank and card payments" },
    { name: "payeeBankName", label: "Payee's bank", placeholder: "e.g. Maybank", hint: "Taken from the supplier when one is chosen and this is blank" },
    { name: "payeeAccountName", label: "Payee's account name" },
    { name: "payeeAccountNo", label: "Payee's account no." },
    { name: "supplierId", label: "Supplier", type: "select", options: suppliers.map((s) => ({ value: s.value, label: s.label })), hint: "Optional" },
    { name: "campaignId", label: "Campaign", type: "select", options: campaigns, hint: "Optional; counts the spend in that campaign's ROAS and CPA" },
  ];
  return (
    <EntityForm
      url={voucherId ? `/api/vouchers/${voucherId}` : "/api/vouchers"}
      method={voucherId ? "PUT" : "POST"}
      extra={voucherId ? undefined : { kind: "expense" }}
      redirectTemplate="/accounting/vouchers/{id}"
      submitLabel={voucherId ? "Save voucher" : "Save as draft voucher"}
      initial={initial ?? { plannedDate: localDate(), paymentMethod: "bank", bankAccountId: banks.length === 1 ? banks[0].value : "" }}
      fields={fields}
    />
  );
}
