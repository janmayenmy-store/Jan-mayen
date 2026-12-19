import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft, ArrowRight } from "lucide-react";
import { ActionButton } from "@/components/forms/action-button";
import { Badge, Card, CardBody, CardHeader, DefinitionList, Notice, Table } from "@/components/ui";
import { requireUser } from "@/lib/auth/session";
import { can } from "@/lib/auth/rbac";
import { formatDateTime } from "@/lib/dates";
import { formatMYR, formatNumber } from "@/lib/money";
import { getSettings } from "@/lib/settings";
import { label } from "@/lib/status";
import { transferDetail } from "@/lib/services/inventory-queries";
import { docTone } from "../../tones";
import { ReceiveTransferForm } from "./receive-form";

export const metadata = { title: "Stock transfer" };

export default async function TransferPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireUser("inventory.view");
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const d = await transferDetail(id);
  if (!d) notFound();
  const { t, from, to, lines } = d;
  const manage = can(user.role, "inventory.manage");
  const valuation = can(user.role, "inventory.valuation");
  const { shopifyStockMode } = await getSettings("inventory");
  const mirrored = [from, to].filter((w) => w.type === "shopify_location" && shopifyStockMode !== "push");
  const shortOf = lines.filter((l) => l.quantity > l.fromAvailable);
  const url = `/api/inventory/transfers/${id}`;
  const units = lines.reduce((a, l) => a + l.quantity, 0);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <Link href="/inventory/transfers" className="mb-2 inline-flex items-center gap-1 text-[12.5px] font-medium text-mist hover:text-ink">
            <ArrowLeft size={14} aria-hidden /> Transfers
          </Link>
          <h2 className="flex flex-wrap items-center gap-3 text-[22px] font-bold tracking-tight text-ink">
            <span className="num">{t.transferNo}</span> <Badge tone={docTone(t.status)}>{label(t.status)}</Badge>
          </h2>
          <p className="mt-1 flex items-center gap-2 text-[13px] text-graphite">
            {from.name} <ArrowRight size={14} aria-hidden /> {to.name} · {formatNumber(units)} units
          </p>
        </div>
        {manage && t.status === "draft" && (
          <div className="flex flex-wrap gap-2">
            {mirrored.length === 0 && (
              <ActionButton url={url} body={{ action: "ship" }} variant="primary" confirm={`Ship ${t.transferNo}? ${formatNumber(units)} units leave ${from.name} now.`}>
                Ship
              </ActionButton>
            )}
            <ActionButton url={url} body={{ action: "cancel" }} variant="danger" confirm="Cancel this draft transfer?">
              Cancel
            </ActionButton>
          </div>
        )}
      </div>

      {mirrored.length > 0 && t.status !== "received" && t.status !== "cancelled" && (
        <Notice tone="caution" title="Shopify location in mirror mode">
          {mirrored.map((w) => w.name).join(" and ")} take{mirrored.length === 1 ? "s" : ""} quantities from Shopify, so this transfer cannot move stock there from the ERP. Transfer in Shopify instead, or switch Settings → Inventory to push mode.
        </Notice>
      )}
      {t.status === "draft" && shortOf.length > 0 && (
        <Notice tone="caution" title="Not enough available">
          {shortOf.map((l) => `${l.label} (${l.fromAvailable} available)`).join(", ")} at {from.name}. Shipping units already committed to orders can leave those orders short, and shipping more than is on hand is refused.
        </Notice>
      )}

      <div className="grid gap-5 lg:grid-cols-3 lg:items-start">
        <Card className="lg:col-span-2">
          <CardHeader title={t.status === "in_transit" && manage ? "Receive at " + to.name : "Items"} description={t.status === "in_transit" && manage ? "Enter what actually arrived. Shortfalls are written off at average cost." : undefined} />
          <CardBody className={t.status === "in_transit" && manage ? undefined : "p-0"}>
            {t.status === "in_transit" && manage ? (
              <ReceiveTransferForm id={id} lines={lines.map((l) => ({ id: l.id, label: l.label, sku: l.sku, quantity: l.quantity }))} />
            ) : (
              <Table>
                <thead>
                  <tr>
                    <th>Product</th>
                    <th className="r">Quantity</th>
                    {t.status === "draft" && <th className="r">Available at {from.code}</th>}
                    {t.status === "received" && <th className="r">Arrived</th>}
                    {valuation && <th className="r">Value at cost</th>}
                  </tr>
                </thead>
                <tbody>
                  {lines.map((l) => (
                    <tr key={l.id}>
                      <td>
                        <Link href={`/products/${l.productId}`} className="hover:underline">
                          {l.label}
                        </Link>
                        <div className="num text-[11.5px] text-mist">{l.sku ?? "No SKU"}</div>
                      </td>
                      <td className="r num">{formatNumber(l.quantity)}</td>
                      {t.status === "draft" && <td className={l.quantity > l.fromAvailable ? "r num text-negative" : "r num"}>{formatNumber(l.fromAvailable)}</td>}
                      {t.status === "received" && <td className={(l.receivedQuantity ?? 0) < l.quantity ? "r num text-negative" : "r num"}>{formatNumber(l.receivedQuantity ?? 0)}</td>}
                      {valuation && <td className="r num">{l.unitCost == null ? "—" : formatMYR(Number(l.unitCost) * l.quantity)}</td>}
                    </tr>
                  ))}
                </tbody>
              </Table>
            )}
          </CardBody>
        </Card>
        <Card>
          <CardHeader title="Details" />
          <CardBody>
            <DefinitionList
              items={[
                { label: "Created", value: `${d.createdByName ?? "—"}, ${formatDateTime(t.createdAt)}` },
                { label: "Shipped", value: t.shippedAt ? formatDateTime(t.shippedAt) : null },
                { label: "Received", value: t.receivedAt ? formatDateTime(t.receivedAt) : null },
                { label: "Note", value: t.note ? <span className="whitespace-pre-line">{t.note}</span> : null },
              ]}
            />
          </CardBody>
        </Card>
      </div>
    </div>
  );
}
