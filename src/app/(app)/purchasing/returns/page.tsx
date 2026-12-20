import Link from "next/link";
import { Plus } from "lucide-react";
import { SelectFilter } from "@/components/forms/filters";
import { Badge, Card, CardBody, EmptyState, LinkButton, Table } from "@/components/ui";
import { requireUser } from "@/lib/auth/session";
import { can } from "@/lib/auth/rbac";
import { formatDate } from "@/lib/dates";
import { formatMYR, formatNumber } from "@/lib/money";
import { readParams, type SearchParams } from "@/lib/page";
import { label } from "@/lib/status";
import { listPurchaseReturns } from "@/lib/services/supplier-credits-queries";
import { returnTone } from "../tones";

export const metadata = { title: "Purchase returns" };

export default async function ReturnsPage({ searchParams }: { searchParams: SearchParams }) {
  const user = await requireUser("purchasing.view");
  const params = await readParams(searchParams);
  const rows = await listPurchaseReturns({ status: params.status });
  const manage = can(user.role, "purchasing.manage");
  return (
    <>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <SelectFilter basePath="/purchasing/returns" params={params} name="status" label="Status" options={["draft", "posted", "cancelled"].map((s) => ({ value: s, label: label(s) }))} />
        {manage && (
          <LinkButton href="/purchasing/returns/new" variant="primary">
            <Plus size={15} aria-hidden /> Return goods
          </LinkButton>
        )}
      </div>
      <Card>
        <CardBody className="p-0">
          {rows.length === 0 ? (
            <EmptyState title="No purchase returns" description="Record goods sent back to a supplier against the receipt they came in on. Posting takes them out of stock; the supplier's credit note then clears the payable." />
          ) : (
            <Table>
              <thead>
                <tr>
                  <th>Return</th>
                  <th>Supplier</th>
                  <th>From receipt</th>
                  <th>Reason</th>
                  <th className="r">Units</th>
                  <th className="r">Supplier price</th>
                  <th>Credit note</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.id}>
                    <td>
                      <Link href={`/purchasing/returns/${r.id}`} className="num font-semibold hover:underline">
                        {r.return_no}
                      </Link>
                      <div className="num text-[11.5px] text-mist">{formatDate(r.return_date)}</div>
                    </td>
                    <td>{r.supplier}</td>
                    <td>
                      <Link href={`/purchasing/receipts/${r.grn_id}`} className="num hover:underline">
                        {r.grn_no}
                      </Link>
                      <div className="text-[11.5px] text-mist">{r.warehouse}</div>
                    </td>
                    <td className="max-w-[260px] truncate text-[12.5px]" title={r.reason}>
                      {r.reason}
                    </td>
                    <td className="r num">{formatNumber(r.units)}</td>
                    <td className="r num">{formatMYR(r.value)}</td>
                    <td>
                      {r.credit_id ? (
                        <Link href={`/purchasing/credit-notes/${r.credit_id}`} className="num hover:underline">
                          {r.credit_no}
                        </Link>
                      ) : r.status === "posted" ? (
                        <span className="text-[12.5px] text-caution">Awaiting</span>
                      ) : (
                        <span className="text-mist">—</span>
                      )}
                    </td>
                    <td>
                      <Badge tone={returnTone(r.status)}>{label(r.status)}</Badge>
                      {r.cost_only && <div className="mt-1 text-[11px] text-mist">Cost only</div>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </Table>
          )}
        </CardBody>
      </Card>
    </>
  );
}
