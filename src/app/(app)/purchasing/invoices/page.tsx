import Link from "next/link";
import { Plus } from "lucide-react";
import { SelectFilter } from "@/components/forms/filters";
import { Badge, Card, CardBody, EmptyState, LinkButton, Table } from "@/components/ui";
import { requireUser } from "@/lib/auth/session";
import { can } from "@/lib/auth/rbac";
import { formatDate, localDate } from "@/lib/dates";
import { formatMoney, formatMYR } from "@/lib/money";
import { readParams, type SearchParams } from "@/lib/page";
import { label } from "@/lib/status";
import { listInvoices, supplierOptions } from "@/lib/services/purchasing-queries";
import { invoiceTone } from "../tones";

export const metadata = { title: "Supplier invoices" };

const STATUSES = [
  { value: "open", label: "Unpaid" },
  { value: "overdue", label: "Overdue" },
  ...["draft", "posted", "partially_paid", "paid", "void"].map((s) => ({ value: s, label: label(s) })),
];

export default async function InvoicesPage({ searchParams }: { searchParams: SearchParams }) {
  const user = await requireUser("purchasing.view");
  const params = await readParams(searchParams);
  const [rows, suppliers] = await Promise.all([listInvoices({ status: params.status, supplierId: params.supplier }), supplierOptions(false)]);
  const today = localDate();
  const outstanding = rows.filter((i) => ["posted", "partially_paid"].includes(i.status)).reduce((a, i) => a + Number(i.total_myr) - Number(i.amount_paid_myr), 0);
  return (
    <>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <SelectFilter basePath="/purchasing/invoices" params={params} name="status" label="All statuses" options={STATUSES} />
          <SelectFilter basePath="/purchasing/invoices" params={params} name="supplier" label="All suppliers" options={suppliers.map((s) => ({ value: s.value, label: s.label }))} />
        </div>
        <div className="flex items-center gap-4">
          {outstanding > 0 && (
            <span className="text-[12.5px] text-graphite">
              Outstanding in view <span className="num font-semibold text-ink">{formatMYR(outstanding)}</span>
            </span>
          )}
          {can(user.role, "accounting.manage") && (
            <LinkButton href="/purchasing/invoices/new" variant="primary">
              <Plus size={15} aria-hidden /> Enter invoice
            </LinkButton>
          )}
        </div>
      </div>
      <Card>
        <CardBody className="p-0">
          {rows.length === 0 ? (
            <EmptyState title="No supplier invoices" description={params.status || params.supplier ? "Nothing matches these filters." : "Enter invoices as they arrive; matching one to a goods receipt clears the received-not-invoiced balance."} />
          ) : (
            <Table>
              <thead>
                <tr>
                  <th>Invoice</th>
                  <th>Supplier</th>
                  <th>Date</th>
                  <th>Due</th>
                  <th>Matched to</th>
                  <th className="r">Total</th>
                  <th className="r">Outstanding</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((i) => {
                  const open = ["posted", "partially_paid"].includes(i.status);
                  return (
                    <tr key={i.id}>
                      <td>
                        <Link href={`/purchasing/invoices/${i.id}`} className="font-semibold hover:underline">
                          {i.supplier_invoice_no}
                        </Link>
                        <div className="num text-[11.5px] text-mist">{i.internal_no}</div>
                      </td>
                      <td>{i.supplier}</td>
                      <td className="num">{formatDate(i.invoice_date)}</td>
                      <td className="num">{formatDate(i.due_date)}</td>
                      <td className="num text-[12.5px]">{[i.po_no, i.grn_no].filter(Boolean).join(" · ") || <span className="font-sans text-mist">—</span>}</td>
                      <td className="r num">
                        {formatMYR(i.total_myr)}
                        {i.currency !== "MYR" && <div className="text-[11.5px] text-mist">{formatMoney(i.total, i.currency)}</div>}
                      </td>
                      <td className="r num">{open ? formatMYR(Number(i.total_myr) - Number(i.amount_paid_myr)) : "—"}</td>
                      <td>
                        <Badge tone={invoiceTone(i.status, i.due_date)}>{open && i.due_date < today ? "Overdue" : label(i.status)}</Badge>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </Table>
          )}
        </CardBody>
      </Card>
    </>
  );
}
