import Link from "next/link";
import { SelectFilter } from "@/components/forms/filters";
import { Badge, Card, CardBody, EmptyState, Table } from "@/components/ui";
import { requireUser } from "@/lib/auth/session";
import { formatDate } from "@/lib/dates";
import { formatMYR, formatNumber } from "@/lib/money";
import { readParams, type SearchParams } from "@/lib/page";
import { label } from "@/lib/status";
import { listReceipts } from "@/lib/services/purchasing-queries";
import { grnTone } from "../tones";

export const metadata = { title: "Goods received" };

export default async function ReceiptsPage({ searchParams }: { searchParams: SearchParams }) {
  await requireUser("purchasing.view");
  const params = await readParams(searchParams);
  const rows = await listReceipts({ status: params.status });
  return (
    <>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <SelectFilter basePath="/purchasing/receipts" params={params} name="status" label="All statuses" options={["draft", "posted", "cancelled"].map((s) => ({ value: s, label: label(s) }))} />
        <p className="text-[12px] text-mist">Receive stock from an open purchase order&apos;s page.</p>
      </div>
      <Card>
        <CardBody className="p-0">
          {rows.length === 0 ? (
            <EmptyState title="No goods receipts" description="Open an approved purchase order and use Receive stock when goods arrive." />
          ) : (
            <Table>
              <thead>
                <tr>
                  <th>Receipt</th>
                  <th>Purchase order</th>
                  <th>Warehouse</th>
                  <th className="r">Units</th>
                  <th className="r">Landed charges</th>
                  <th className="r">Value</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((g) => (
                  <tr key={g.id}>
                    <td>
                      <Link href={`/purchasing/receipts/${g.id}`} className="num font-semibold hover:underline">
                        {g.grn_no}
                      </Link>
                      <div className="num text-[11.5px] text-mist">{formatDate(g.received_date)}</div>
                    </td>
                    <td>
                      <Link href={`/purchasing/orders/${g.po_id}`} className="num hover:underline">
                        {g.po_no}
                      </Link>
                      <div className="text-[11.5px] text-mist">{g.supplier}</div>
                    </td>
                    <td>{g.warehouse}</td>
                    <td className="r num">{formatNumber(g.units)}</td>
                    <td className="r num">{Number(g.charges) ? formatMYR(g.charges) : "—"}</td>
                    <td className="r num">
                      {formatMYR(g.value)}
                      {g.status === "draft" && Number(g.charges) > 0 && <div className="text-[11.5px] text-mist">before charges</div>}
                    </td>
                    <td>
                      <Badge tone={grnTone(g.status)}>{label(g.status)}</Badge>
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
