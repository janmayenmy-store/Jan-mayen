import { notFound } from "next/navigation";
import Link from "next/link";
import { Card, CardBody, CardHeader, Notice } from "@/components/ui";
import { requireUser } from "@/lib/auth/session";
import { formatDate, localDate } from "@/lib/dates";
import { formatMYR } from "@/lib/money";
import { openInvoices, paymentForAllocation } from "@/lib/services/purchasing-queries";
import { AllocateForm } from "./allocate-form";

export const metadata = { title: "Allocate supplier payment" };

export default async function AllocatePaymentPage({ params }: { params: Promise<{ id: string }> }) {
  await requireUser("accounting.manage");
  const { id } = await params;
  const pay = await paymentForAllocation(id);
  if (!pay) notFound();
  const invoices = await openInvoices(pay.supplier_id);
  const unallocated = Number(pay.unallocated);
  return (
    <div className="space-y-4">
      <Link href={`/purchasing/payments?supplier=${pay.supplier_id}`} className="text-[12.5px] text-mist hover:text-ink">
        ← Supplier payments
      </Link>
      <Card>
        <CardHeader
          title={`Allocate ${pay.payment_no}`}
          description={`${pay.supplier} · paid ${formatDate(pay.payment_date)} · ${formatMYR(pay.amount_myr)}${pay.reference ? ` · ${pay.reference}` : ""}. Applies the credit to invoices; the payment already reduced payables, so no new ledger entry is posted except any exchange difference.`}
        />
        <CardBody>
          {unallocated < 0.005 ? (
            <Notice tone="positive">This payment is fully allocated.</Notice>
          ) : (
            <AllocateForm
              paymentId={pay.id}
              supplierId={pay.supplier_id}
              unallocated={unallocated}
              invoices={invoices.map((i) => ({ id: i.id, supplierId: i.supplier_id, internalNo: i.internal_no, supplierInvoiceNo: i.supplier_invoice_no, dueDate: i.due_date, outstanding: Number(i.outstanding), currency: i.currency, foreignTotal: Number(i.total) }))}
              today={localDate()}
            />
          )}
        </CardBody>
      </Card>
    </div>
  );
}
