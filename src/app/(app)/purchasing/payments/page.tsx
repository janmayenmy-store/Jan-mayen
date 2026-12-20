import Link from "next/link";
import { Plus } from "lucide-react";
import { SelectFilter } from "@/components/forms/filters";
import { Card, CardBody, EmptyState, LinkButton, Table } from "@/components/ui";
import { requireUser } from "@/lib/auth/session";
import { can } from "@/lib/auth/rbac";
import { formatDate } from "@/lib/dates";
import { formatMYR } from "@/lib/money";
import { readParams, type SearchParams } from "@/lib/page";
import { listPayments, supplierOptions } from "@/lib/services/purchasing-queries";

export const metadata = { title: "Supplier payments" };

export default async function PaymentsPage({ searchParams }: { searchParams: SearchParams }) {
  const user = await requireUser("accounting.view");
  const params = await readParams(searchParams);
  const [rows, suppliers] = await Promise.all([listPayments({ supplierId: params.supplier }), supplierOptions(false)]);
  const manage = can(user.role, "accounting.manage");
  return (
    <>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <SelectFilter basePath="/purchasing/payments" params={params} name="supplier" label="Supplier" options={suppliers.map((s) => ({ value: s.value, label: s.label }))} />
        {can(user.role, "accounting.manage") && (
          <LinkButton href="/purchasing/payments/new" variant="primary">
            <Plus size={15} aria-hidden /> Record payment
          </LinkButton>
        )}
      </div>
      <Card>
        <CardBody className="p-0">
          {rows.length === 0 ? (
            <EmptyState title="No supplier payments" description="Record each payment made from a bank account and allocate it to the invoices it settles." />
          ) : (
            <Table>
              <thead>
                <tr>
                  <th>Payment</th>
                  <th>Supplier</th>
                  <th>Paid from</th>
                  <th>Invoices settled</th>
                  <th className="r">Amount</th>
                  <th className="r">Unallocated</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((p) => {
                  const unallocated = Number(p.amount_myr) - Number(p.allocated);
                  return (
                    <tr key={p.id}>
                      <td>
                        <span className="num font-semibold">{p.payment_no}</span>
                        <div className="text-[11.5px] text-mist">
                          {formatDate(p.payment_date)}
                          {p.reference ? ` · ${p.reference}` : ""}
                        </div>
                      </td>
                      <td>{p.supplier}</td>
                      <td>{p.bank}</td>
                      <td className="text-[12.5px]">{p.invoices ?? <span className="text-mist">None</span>}</td>
                      <td className="r num">{formatMYR(p.amount_myr)}</td>
                      <td className={unallocated > 0.004 ? "r num text-caution" : "r num"}>
                        {unallocated > 0.004 ? formatMYR(unallocated) : "—"}
                        {unallocated > 0.004 && manage && (
                          <div>
                            <Link href={`/purchasing/payments/${p.id}/allocate`} className="text-[11.5px] font-semibold text-ink hover:underline">
                              Allocate
                            </Link>
                          </div>
                        )}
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
