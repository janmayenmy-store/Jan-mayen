import Link from "next/link";
import { notFound } from "next/navigation";
import { Card, CardBody, CardHeader, EmptyState, Notice, Table } from "@/components/ui";
import { requireUser } from "@/lib/auth/session";
import { formatDate, localDate } from "@/lib/dates";
import { formatNumber } from "@/lib/money";
import { readParams, type SearchParams } from "@/lib/page";
import { getSettings } from "@/lib/settings";
import { receiptForReturn, returnableReceipts } from "@/lib/services/supplier-credits-queries";
import { ReturnForm } from "./return-form";

export const metadata = { title: "Return goods to supplier" };

export default async function NewReturnPage({ searchParams }: { searchParams: SearchParams }) {
  await requireUser("purchasing.manage");
  const params = await readParams(searchParams);
  const receiptId = params.receipt && /^[0-9a-f-]{36}$/i.test(params.receipt) ? params.receipt : null;

  if (!receiptId) {
    const receipts = await returnableReceipts();
    return (
      <Card>
        <CardHeader title="Return goods to supplier" description="Choose the goods receipt the stock came in on. The return is valued from that receipt, and the purchase order is reopened for the units sent back." />
        <CardBody className="p-0">
          {receipts.length === 0 ? (
            <EmptyState title="Nothing to return" description="Only stock from posted goods receipts can be returned, and every unit received has already been returned or is on a draft return." />
          ) : (
            <Table>
              <thead>
                <tr>
                  <th>Receipt</th>
                  <th>Supplier</th>
                  <th>Purchase order</th>
                  <th>Warehouse</th>
                  <th className="r">Units left to return</th>
                </tr>
              </thead>
              <tbody>
                {receipts.map((g) => (
                  <tr key={g.id}>
                    <td>
                      <Link href={`/purchasing/returns/new?receipt=${g.id}`} className="num font-semibold hover:underline">
                        {g.grn_no}
                      </Link>
                      <div className="num text-[11.5px] text-mist">{formatDate(g.received_date)}</div>
                    </td>
                    <td>{g.supplier}</td>
                    <td className="num">{g.po_no}</td>
                    <td>{g.warehouse}</td>
                    <td className="r num">{formatNumber(g.units_left)}</td>
                  </tr>
                ))}
              </tbody>
            </Table>
          )}
        </CardBody>
      </Card>
    );
  }

  const [data, inv] = await Promise.all([receiptForReturn(receiptId), getSettings("inventory")]);
  if (!data) notFound();
  const { grn, lines } = data;
  const mirror = grn.warehouse_type === "shopify_location" && inv.shopifyStockMode !== "push";

  return (
    <Card>
      <CardHeader
        title={`Return goods from ${grn.grn_no}`}
        description={`${grn.supplier} · ${grn.po_no} · received ${formatDate(grn.received_date)} into ${grn.warehouse}. Enter the units going back; the draft can be checked before it is posted.`}
      />
      <CardBody>
        {grn.status !== "posted" ? (
          <Notice tone="caution">{grn.grn_no} is {grn.status}. Only stock from a posted receipt can be returned.</Notice>
        ) : (
          <>
            {mirror && (
              <div className="mb-5">
                <Notice tone="info" title={`${grn.warehouse} mirrors Shopify`}>
                  Shopify holds this location&apos;s stock count, so the ERP will not change it. Post the return as &quot;cost only&quot;, then reduce the units in Shopify; the next sync records that reduction against this return instead of as a loss.
                </Notice>
              </div>
            )}
            <ReturnForm goodsReceiptId={grn.id} minDate={grn.received_date} today={localDate()} lines={lines.map((l) => ({ id: l.id, label: l.label, sku: l.sku, received: l.received, returned: l.returned, unitCost: Number(l.unit_cost_myr) }))} />
          </>
        )}
      </CardBody>
    </Card>
  );
}
