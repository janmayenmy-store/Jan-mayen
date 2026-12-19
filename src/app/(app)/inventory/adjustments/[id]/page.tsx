import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { ActionButton } from "@/components/forms/action-button";
import { Badge, Card, CardBody, CardHeader, DefinitionList, Notice, Table } from "@/components/ui";
import { requireUser } from "@/lib/auth/session";
import { can } from "@/lib/auth/rbac";
import { formatDateTime } from "@/lib/dates";
import { formatMYR, formatNumber } from "@/lib/money";
import { getSettings } from "@/lib/settings";
import { label } from "@/lib/status";
import { ADJUSTMENT_REASONS, type AdjustmentReason } from "@/lib/services/inventory-ops";
import { adjustmentDetail } from "@/lib/services/inventory-queries";
import { docTone } from "../../tones";

export const metadata = { title: "Stock adjustment" };

/** The on-hand change a line will make, as postAdjustment applies it. */
const effect = (reason: AdjustmentReason, qty: number) => (["write_off", "sample", "gift"].includes(reason) ? -Math.abs(qty) : reason === "damage" ? 0 : qty);

export default async function AdjustmentPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireUser("inventory.view");
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const d = await adjustmentDetail(id);
  if (!d) notFound();
  const { adj, warehouse } = d;
  const reason = adj.reason as AdjustmentReason;
  const manage = can(user.role, "inventory.manage");
  const valuation = can(user.role, "inventory.valuation");
  const { shopifyStockMode } = await getSettings("inventory");
  const blocked = adj.status === "draft" && warehouse.type === "shopify_location" && shopifyStockMode !== "push";
  const url = `/api/inventory/adjustments/${id}`;
  const value = d.lines.reduce((a, l) => (l.unitCost == null ? a : a + effect(reason, l.quantity) * Number(l.unitCost)), 0);
  const missingCost = d.lines.filter((l) => l.unitCost == null).length;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <Link href="/inventory/adjustments" className="mb-2 inline-flex items-center gap-1 text-[12.5px] font-medium text-mist hover:text-ink">
            <ArrowLeft size={14} aria-hidden /> Adjustments
          </Link>
          <h2 className="flex flex-wrap items-center gap-3 text-[22px] font-bold tracking-tight text-ink">
            <span className="num">{adj.adjustmentNo}</span> <Badge tone={docTone(adj.status)}>{label(adj.status)}</Badge>
          </h2>
          <p className="mt-1 text-[13px] text-graphite">
            {ADJUSTMENT_REASONS[reason] ?? adj.reason} · {warehouse.name}
          </p>
        </div>
        {manage && adj.status === "draft" && (
          <div className="flex flex-wrap gap-2">
            {!blocked && (
              <ActionButton url={url} body={{ action: "post" }} variant="primary" confirm={`Post ${adj.adjustmentNo}? Stock at ${warehouse.name} changes now${warehouse.type === "shopify_location" ? " and is pushed to Shopify" : ""}.`}>
                Post adjustment
              </ActionButton>
            )}
            <ActionButton url={url} body={{ action: "delete" }} variant="danger" confirm="Delete this draft?">
              Delete draft
            </ActionButton>
          </div>
        )}
      </div>

      {blocked && (
        <Notice tone="caution" title={`${warehouse.name} mirrors Shopify`}>
          This draft cannot be posted while Settings → Inventory is in mirror mode. Make the change in Shopify admin and delete this draft, or switch to push mode.
        </Notice>
      )}
      {adj.status === "draft" && valuation && missingCost > 0 && (
        <Notice tone="caution">{missingCost} item{missingCost === 1 ? " has" : "s have"} no unit cost, so the stock changes but nothing is booked to the ledger for {missingCost === 1 ? "it" : "them"}.</Notice>
      )}

      <div className="grid gap-5 lg:grid-cols-3 lg:items-start">
        <Card className="lg:col-span-2">
          <CardHeader title="Items" description={reason === "damage" ? "Damaged units stay on hand and move out of available stock." : undefined} />
          <CardBody className="p-0">
            <Table>
              <thead>
                <tr>
                  <th>Product</th>
                  <th className="r">Entered</th>
                  <th className="r">On-hand change</th>
                  {adj.status === "draft" && <th className="r">On hand now</th>}
                  {valuation && <th className="r">Value</th>}
                </tr>
              </thead>
              <tbody>
                {d.lines.map((l) => {
                  const delta = effect(reason, l.quantity);
                  return (
                    <tr key={l.id}>
                      <td>
                        <Link href={`/products/${l.productId}`} className="hover:underline">
                          {l.label}
                        </Link>
                        <div className="text-[11.5px] text-mist">
                          <span className="num">{l.sku ?? "No SKU"}</span>
                          {l.note && ` · ${l.note}`}
                        </div>
                      </td>
                      <td className="r num">{formatNumber(l.quantity)}</td>
                      <td className={delta > 0 ? "r num text-positive" : delta < 0 ? "r num text-negative" : "r num"}>
                        {delta > 0 ? "+" : ""}
                        {reason === "damage" ? `${l.quantity} damaged` : formatNumber(delta)}
                      </td>
                      {adj.status === "draft" && <td className="r num">{formatNumber(l.current.onHand)}</td>}
                      {valuation && <td className="r num">{l.unitCost == null ? <span className="text-caution">No cost</span> : reason === "damage" ? "—" : formatMYR(delta * Number(l.unitCost))}</td>}
                    </tr>
                  );
                })}
                {valuation && reason !== "damage" && (
                  <tr className="font-semibold">
                    <td colSpan={adj.status === "draft" ? 4 : 3}>Net change in stock value{adj.status === "draft" ? " (at today's average cost)" : ""}</td>
                    <td className="r num">{formatMYR(value)}</td>
                  </tr>
                )}
              </tbody>
            </Table>
          </CardBody>
        </Card>
        <Card>
          <CardHeader title="Details" />
          <CardBody>
            <DefinitionList
              items={[
                { label: "Created", value: `${d.createdByName ?? "—"}, ${formatDateTime(adj.createdAt)}` },
                { label: "Posted", value: adj.postedAt ? `${d.postedByName ?? "—"}, ${formatDateTime(adj.postedAt)}` : null },
                { label: "Booked to", value: reason === "damage" ? "No ledger entry (units stay in stock)" : reason === "sample" || reason === "gift" ? "6020 Influencers & content production" : "5010 Inventory shrinkage & write-offs" },
                { label: "Note", value: adj.note ? <span className="whitespace-pre-line">{adj.note}</span> : null },
                { label: "Movements", value: adj.status === "posted" ? <Link href={`/inventory/movements?q=${adj.adjustmentNo}&period=ytd`} className="hover:underline">View movements</Link> : null },
              ]}
            />
          </CardBody>
        </Card>
      </div>
    </div>
  );
}
