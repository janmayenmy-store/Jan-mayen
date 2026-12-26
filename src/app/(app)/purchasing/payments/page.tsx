import Link from "next/link";
import { Plus } from "lucide-react";
import { SelectFilter } from "@/components/forms/filters";
import { ActionButton } from "@/components/forms/action-button";
import { PendingApprovals } from "@/components/accounting/approval-notice";
import { listApprovals } from "@/lib/services/approvals";
import { Badge, Card, CardBody, EmptyState, LinkButton, Table } from "@/components/ui";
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
  const [rows, suppliers, pendingAll] = await Promise.all([listPayments({ supplierId: params.supplier }), supplierOptions(false), listApprovals({ status: "pending" })]);
  const pending = pendingAll.filter((a) => (a.documentType === "supplier_payment" && (!params.supplier || a.payload.supplierId === params.supplier)) || a.documentType === "supplier_payment_void");
  const voidWaiting = new Set(pending.filter((a) => a.documentType === "supplier_payment_void").map((a) => a.documentId));
  const manage = can(user.role, "accounting.manage");
  return (
    <>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <SelectFilter basePath="/purchasing/payments" params={params} name="supplier" label="Supplier" options={suppliers.map((s) => ({ value: s.value, label: s.label }))} />
        {can(user.role, "accounting.manage") && (
          <LinkButton href="/purchasing/payments/new" variant="primary">
            <Plus size={15} aria-hidden /> New payment voucher
          </LinkButton>
        )}
      </div>
      {pending.length > 0 && (
        <div className="mb-4">
          <PendingApprovals approvals={pending} title="Payments and voids waiting for approval" />
        </div>
      )}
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
                  {manage && <th aria-label="Actions" />}
                </tr>
              </thead>
              <tbody>
                {rows.map((p) => {
                  const isVoid = p.status === "void";
                  const unallocated = isVoid ? 0 : Number(p.amount_myr) - Number(p.allocated);
                  return (
                    <tr key={p.id} className={isVoid ? "opacity-60" : undefined}>
                      <td>
                        <span className={isVoid ? "num font-semibold line-through" : "num font-semibold"}>{p.payment_no}</span>
                        {p.voucher_id && (
                          <Link href={`/accounting/vouchers/${p.voucher_id}`} className="ml-2 text-[11.5px] font-semibold text-graphite hover:underline">
                            {p.voucher_no}
                          </Link>
                        )}
                        {isVoid && (
                          <Badge tone="neutral" className="ml-2">
                            Void
                          </Badge>
                        )}
                        <div className="text-[11.5px] text-mist">
                          {formatDate(p.payment_date)}
                          {p.reference ? ` · ${p.reference}` : ""}
                        </div>
                        {isVoid && p.void_reason && <div className="text-[11.5px] text-mist">Void: {p.void_reason}</div>}
                      </td>
                      <td>{p.supplier}</td>
                      <td>{p.bank}</td>
                      <td className="text-[12.5px]">{isVoid ? <span className="text-mist">Reopened</span> : (p.invoices ?? <span className="text-mist">None</span>)}</td>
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
                      {manage && (
                        <td className="r">
                          {!isVoid && voidWaiting.has(p.id) && <span className="text-[11.5px] text-caution">Void waiting for approval</span>}
                          {!isVoid && !voidWaiting.has(p.id) && (
                            <ActionButton
                              url={`/api/purchasing/payments/${p.id}/void`}
                              size="sm"
                              variant="ghost"
                              prompt={`Void ${p.payment_no}? The bank entry is reversed and the invoices it paid are reopened. Reason:`}
                            >
                              Void
                            </ActionButton>
                          )}
                        </td>
                      )}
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
