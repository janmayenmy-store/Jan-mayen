import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { ActionButton } from "@/components/forms/action-button";
import { Badge, Card, CardBody, CardHeader, DefinitionList, LinkButton, Notice, Table } from "@/components/ui";
import { requireUser } from "@/lib/auth/session";
import { can } from "@/lib/auth/rbac";
import { formatDate } from "@/lib/dates";
import { formatMYR, formatNumber } from "@/lib/money";
import { getSettings } from "@/lib/settings";
import { label } from "@/lib/status";
import { purchaseReturnDetail } from "@/lib/services/supplier-credits-queries";
import { creditTone, returnTone } from "../../tones";

export const metadata = { title: "Purchase return" };

const EVENT: Record<string, string> = { main: "Return posted", "main:reversal": "Reversal" };

export default async function ReturnPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireUser("purchasing.view");
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const [d, inv] = await Promise.all([purchaseReturnDetail(id), getSettings("inventory")]);
  if (!d) notFound();
  const { ret, lines, credits, entries } = d;
  const manage = can(user.role, "purchasing.manage");
  const mirrored = ret.warehouse_type === "shopify_location" && inv.shopifyStockMode !== "push";
  const url = `/api/purchasing/returns/${id}`;
  const supplierValue = lines.reduce((a, l) => a + l.quantity * Number(l.unit_cost_myr), 0);
  const avgValue = lines.every((l) => l.unit_avg_cost != null) ? lines.reduce((a, l) => a + l.quantity * Number(l.unit_avg_cost), 0) : null;
  const units = lines.reduce((a, l) => a + l.quantity, 0);
  const liveCredit = credits.find((c) => c.status !== "void");

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <Link href="/purchasing/returns" className="mb-2 inline-flex items-center gap-1 text-[12.5px] font-medium text-mist hover:text-ink">
            <ArrowLeft size={14} aria-hidden /> Purchase returns
          </Link>
          <h2 className="flex flex-wrap items-center gap-3 text-[22px] font-bold tracking-tight text-ink">
            <span className="num">{ret.return_no}</span>
            <Badge tone={returnTone(ret.status)}>{label(ret.status)}</Badge>
            {ret.cost_only && <Badge tone="neutral">Cost only</Badge>}
          </h2>
          <p className="mt-1 text-[13px] text-graphite">
            <Link href={`/suppliers/${ret.supplier_id}`} className="font-semibold hover:underline">
              {ret.supplier}
            </Link>{" "}
            · {formatDate(ret.return_date)} · from {ret.warehouse}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {manage && ret.status === "draft" && !mirrored && (
            <ActionButton url={url} body={{ action: "post" }} variant="primary" confirm={`Post ${ret.return_no}? ${units} unit${units === 1 ? "" : "s"} leave ${ret.warehouse} at average cost, and the purchase order is reopened for them.`}>
              Post return
            </ActionButton>
          )}
          {manage && ret.status === "draft" && mirrored && (
            <ActionButton
              url={url}
              body={{ action: "post_cost_only" }}
              variant="primary"
              confirm={`Post ${ret.return_no} cost only? The ledger and average cost are updated now. Then reduce the units in Shopify admin; the sync records that against this return.`}
            >
              Post cost only
            </ActionButton>
          )}
          {manage && ret.status === "draft" && (
            <ActionButton url={url} body={{ action: "cancel" }} variant="danger" confirm={`Cancel ${ret.return_no}? Nothing has been posted yet.`}>
              Cancel
            </ActionButton>
          )}
          {ret.status === "posted" && !liveCredit && can(user.role, "accounting.manage") && (
            <LinkButton href={`/purchasing/credit-notes/new?return=${id}`} variant="primary">
              Record supplier credit note
            </LinkButton>
          )}
        </div>
      </div>

      {ret.status === "draft" && mirrored && (
        <Notice tone="info" title={`${ret.warehouse} mirrors Shopify`}>
          The ERP does not change this location&apos;s stock count. Post cost only, then reduce the units in Shopify; until then the reconciliation lists them as a timing difference.
        </Notice>
      )}
      {ret.status === "draft" && !mirrored && <Notice tone="info">Draft: stock and the ledger are unchanged. Check the units against what is physically going back, then post.</Notice>}
      {ret.status === "posted" && ret.cost_only && d.shopifyUnitsPending > 0 && (
        <Notice tone="caution" title="Waiting for Shopify">
          {d.shopifyUnitsPending} unit{d.shopifyUnitsPending === 1 ? "" : "s"} still to be removed in Shopify. Once Shopify&apos;s stock drops, the sync records the reduction against {ret.return_no}.
        </Notice>
      )}
      {ret.status === "posted" && !liveCredit && (
        <Notice tone="caution" title="Awaiting the supplier's credit note">
          {formatMYR(supplierValue)} sits in 2100 Goods received not invoiced as a debit until the supplier&apos;s credit note is recorded against this return.
        </Notice>
      )}

      <div className="grid gap-5 lg:grid-cols-3 lg:items-start">
        <Card className="lg:col-span-2">
          <CardHeader title="Units returned" />
          <CardBody className="p-0">
            <Table>
              <thead>
                <tr>
                  <th>Item</th>
                  <th className="r">Received</th>
                  <th className="r">Returned</th>
                  <th className="r">Supplier price</th>
                  <th className="r">Average cost</th>
                </tr>
              </thead>
              <tbody>
                {lines.map((l) => (
                  <tr key={l.id}>
                    <td>
                      {l.label}
                      <div className="num text-[11.5px] text-mist">{l.sku ?? "no SKU"}</div>
                    </td>
                    <td className="r num">{formatNumber(l.received)}</td>
                    <td className="r num font-semibold">{formatNumber(l.quantity)}</td>
                    <td className="r num">{formatMYR(l.unit_cost_myr)}</td>
                    <td className="r num">{l.unit_avg_cost ? formatMYR(l.unit_avg_cost) : <span className="text-mist">on posting</span>}</td>
                  </tr>
                ))}
              </tbody>
            </Table>
            <dl className="ml-auto grid max-w-sm grid-cols-[1fr_auto] gap-x-6 gap-y-1.5 px-5 py-4 text-[13px]">
              <dt className="text-graphite">To be credited by the supplier</dt>
              <dd className="num text-right font-semibold">{formatMYR(supplierValue)}</dd>
              {avgValue != null && (
                <>
                  <dt className="text-graphite">Left inventory at average cost</dt>
                  <dd className="num text-right">{formatMYR(avgValue)}</dd>
                  <dt className="text-graphite">Cost variance (5020)</dt>
                  <dd className="num text-right">{formatMYR(avgValue - supplierValue)}</dd>
                </>
              )}
            </dl>
          </CardBody>
        </Card>
        <div className="space-y-5">
          <Card>
            <CardHeader title="Details" />
            <CardBody>
              <DefinitionList
                items={[
                  { label: "Reason", value: ret.reason },
                  {
                    label: "Goods receipt",
                    value: (
                      <Link href={`/purchasing/receipts/${ret.grn_id}`} className="num hover:underline">
                        {ret.grn_no}
                      </Link>
                    ),
                  },
                  {
                    label: "Purchase order",
                    value: (
                      <Link href={`/purchasing/orders/${ret.po_id}`} className="num hover:underline">
                        {ret.po_no}
                      </Link>
                    ),
                  },
                  { label: "Created by", value: ret.created_by },
                  { label: "Posted", value: ret.posted_at ? `${formatDate(ret.posted_at.slice(0, 10))}${ret.posted_by ? ` by ${ret.posted_by}` : ""}` : null },
                  { label: "Note", value: ret.note ? <span className="whitespace-pre-line">{ret.note}</span> : null },
                ]}
              />
            </CardBody>
          </Card>
          <Card>
            <CardHeader title="Credit notes" />
            <CardBody className={credits.length ? "p-0" : undefined}>
              {credits.length === 0 ? (
                <p className="text-[12.5px] text-mist">{ret.status === "posted" ? "None recorded yet." : "Recorded once the return is posted."}</p>
              ) : (
                <Table>
                  <tbody>
                    {credits.map((c) => (
                      <tr key={c.id}>
                        <td>
                          <Link href={`/purchasing/credit-notes/${c.id}`} className="num font-semibold hover:underline">
                            {c.credit_no}
                          </Link>
                          <div className="text-[11.5px] text-mist">{c.supplier_credit_note_no}</div>
                        </td>
                        <td className="r num">{formatMYR(c.total_myr)}</td>
                        <td>
                          <Badge tone={creditTone(c.status)}>{label(c.status)}</Badge>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </Table>
              )}
            </CardBody>
          </Card>
          <Card>
            <CardHeader title="Ledger entries" />
            <CardBody className={entries.length ? "p-0" : undefined}>
              {entries.length === 0 ? (
                <p className="text-[12.5px] text-mist">None yet.</p>
              ) : (
                <Table>
                  <tbody>
                    {entries.map((e) => (
                      <tr key={e.id}>
                        <td>
                          <Link href={`/accounting/journal/${e.id}`} className="num font-semibold hover:underline">
                            {e.entry_no}
                          </Link>
                          <div className="text-[11.5px] text-mist">
                            {formatDate(e.entry_date)} · {EVENT[e.source_event] ?? e.source_event}
                          </div>
                        </td>
                        <td className="r num">{formatMYR(e.amount)}</td>
                      </tr>
                    ))}
                  </tbody>
                </Table>
              )}
            </CardBody>
          </Card>
        </div>
      </div>
    </div>
  );
}
