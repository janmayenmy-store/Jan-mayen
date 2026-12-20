import { asc, eq } from "drizzle-orm";
import { Card, CardBody, CardHeader, Notice } from "@/components/ui";
import { requireUser } from "@/lib/auth/session";
import { db, schema } from "@/lib/db";
import { localDate } from "@/lib/dates";
import { readParams, type SearchParams } from "@/lib/page";
import { openInvoices, supplierOptions } from "@/lib/services/purchasing-queries";
import { PaymentForm } from "./payment-form";

export const metadata = { title: "Record supplier payment" };

export default async function NewPaymentPage({ searchParams }: { searchParams: SearchParams }) {
  await requireUser("accounting.manage");
  const params = await readParams(searchParams);
  const [suppliers, banks, invoices] = await Promise.all([
    supplierOptions(false),
    db()
      .select({ value: schema.bankAccounts.id, name: schema.bankAccounts.name, masked: schema.bankAccounts.accountNoMasked })
      .from(schema.bankAccounts)
      .where(eq(schema.bankAccounts.isActive, true))
      .orderBy(asc(schema.bankAccounts.name)),
    openInvoices(),
  ]);
  return (
    <Card>
      <CardHeader title="Record supplier payment" description="Posts Dr 2000 Accounts payable, Cr the bank account. Allocations mark invoices paid or part-paid; a foreign-currency invoice settled in full posts the exchange difference to 4910." />
      <CardBody>
        {banks.length === 0 ? (
          <Notice tone="caution" title="No bank account">
            Add a bank account under Accounting before recording payments.
          </Notice>
        ) : (
          <PaymentForm
            suppliers={suppliers.map((s) => ({ value: s.value, label: s.label }))}
            banks={banks.map((b) => ({ value: b.value, label: b.masked ? `${b.name} (${b.masked})` : b.name }))}
            invoices={invoices.map((i) => ({ id: i.id, supplierId: i.supplier_id, internalNo: i.internal_no, supplierInvoiceNo: i.supplier_invoice_no, dueDate: i.due_date, outstanding: Number(i.outstanding), currency: i.currency, foreignTotal: Number(i.total) }))}
            initialSupplier={params.supplier}
            initialInvoice={params.invoice}
            today={localDate()}
          />
        )}
      </CardBody>
    </Card>
  );
}
