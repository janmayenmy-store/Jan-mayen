import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { ActionButton } from "@/components/forms/action-button";
import { Badge, Card, CardBody, CardHeader, DefinitionList, LinkButton, Notice, Table } from "@/components/ui";
import { requireUser } from "@/lib/auth/session";
import { can } from "@/lib/auth/rbac";
import { formatDate, formatDateTime } from "@/lib/dates";
import { formatMYR, formatNumber } from "@/lib/money";
import { getSettings } from "@/lib/settings";
import { label } from "@/lib/status";
import { allocateCharges } from "@/lib/services/purchasing";
import { receiptDetail } from "@/lib/services/purchasing-queries";
import { grnTone, invoiceTone } from "../../tones";

export const metadata = { title: "Goods receipt" };

const CHARGE: Record<string, string> = { shipping: "Freight / shipping", import_duty: "Import duty", customs_clearance: "Customs clearance", insurance: "Insurance", packaging: "Packaging", other: "Other" };

export default async function ReceiptPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireUser("purchasing.view");
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const d = await receiptDetail(id);
  if (!d) notFound();
  const { grn, po, supplier, warehouse, lines, charges } = d;
  const manage = can(user.role, "purchasing.manage");
  const { shopifyStockMode } = await getSettings("inventory");
  const mirrored = warehouse.type === "shopify_location" && shopifyStockMode !== "push";
  const url = `/api/purchasing/receipts/${id}`;

  // Drafts: preview how the charges will be allocated; posted receipts carry the allocated figure.
  let preview: number[] | null = null;
  let previewError: string | null = null;
  if (grn.status === "draft" && charges.length) {
    try {
      preview = allocateCharges(
        lines.map((l) => ({ quantity: l.quantity, unitCostMyr: Number(l.unitCostMyr), weightGrams: l.weightGrams })),
        charges.map((c) => ({ amount: Number(c.amount), allocationMethod: c.allocationMethod })),
      ).map((sen, i) => sen / 100 / lines[i].quantity);
    } catch (e) {
      previewError = (e as Error).message;
    }
  }
  const landed = (i: number) => (grn.status === "draft" ? (preview?.[i] ?? 0) : Number(lines[i].landedCostPerUnit));
  const goods = lines.reduce((a, l) => a + l.quantity * Number(l.unitCostMyr), 0);
  const chargeTotal = charges.reduce((a, c) => a + Number(c.amount), 0);
  const invoiced = d.invoices.some((i) => i.status !== "void");

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <Link href="/purchasing/receipts" className="mb-2 inline-flex items-center gap-1 text-[12.5px] font-medium text-mist hover:text-ink">
            <ArrowLeft size={14} aria-hidden /> Goods received
          </Link>
          <h2 className="flex flex-wrap items-center gap-3 text-[22px] font-bold tracking-tight text-ink">
            <span className="num">{grn.grnNo}</span> <Badge tone={grnTone(grn.status)}>{label(grn.status)}</Badge>
          </h2>
          <p className="mt-1 text-[13px] text-graphite">
            <Link href={`/purchasing/orders/${po.id}`} className="num font-semibold hover:underline">
              {po.poNo}
            </Link>{" "}
            · {supplier.name} · into {warehouse.name} · {formatDate(grn.receivedDate)}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {manage && grn.status === "draft" && !mirrored && (
            <ActionButton url={url} body={{ action: "post" }} variant="primary" confirm={`Post ${grn.grnNo}? Stock in ${warehouse.name} and average cost will be updated.`}>
              Post receipt
            </ActionButton>
          )}
          {manage && grn.status === "draft" && mirrored && (
            <ActionButton url={url} body={{ action: "post_cost_only" }} variant="primary" confirm="Post cost only? Average cost and the ledger are updated; receive the units in Shopify admin so the mirrored stock follows.">
              Post cost only
            </ActionButton>
          )}
          {manage && grn.status === "draft" && (
            <ActionButton url={url} body={{ action: "cancel" }} variant="danger" confirm={`Cancel ${grn.grnNo}? Nothing has been posted yet.`}>
              Cancel
            </ActionButton>
          )}
          {grn.status === "posted" && !invoiced && can(user.role, "accounting.manage") && (
            <LinkButton href={`/purchasing/invoices/new?receipt=${id}`} variant="primary">
              Enter supplier invoice
            </LinkButton>
          )}
          {manage && grn.status === "posted" && (
            <LinkButton href={`/purchasing/returns/new?receipt=${id}`}>Return goods</LinkButton>
          )}
        </div>
      </div>

      {grn.status === "draft" && mirrored && (
        <Notice tone="caution" title={`${warehouse.name} mirrors Shopify`}>
          The ERP reads stock for this location from Shopify and will not change it. Posting cost only records the cost and the ledger entry; receive the units in Shopify admin and the next sync brings the quantity in.
        </Notice>
      )}
      {previewError && (
        <Notice tone="negative" title="Charges cannot be allocated">
          {previewError}
        </Notice>
      )}

      <div className="grid gap-5 lg:grid-cols-3 lg:items-start">
        <Card className="lg:col-span-2">
          <CardHeader title="Items received" description={grn.status === "draft" && charges.length ? "Landed cost shown is a preview; it is fixed when the receipt is posted." : undefined} />
          <CardBody className="p-0">
            <Table>
              <thead>
                <tr>
                  <th>Product</th>
                  <th className="r">Qty</th>
                  <th className="r">Supplier cost</th>
                  <th className="r">Landed / unit</th>
                  <th className="r">Unit cost</th>
                  <th className="r">Value</th>
                </tr>
              </thead>
              <tbody>
                {lines.map((l, i) => {
                  const unit = Number(l.unitCostMyr) + landed(i);
                  return (
                    <tr key={l.id}>
                      <td>
                        {l.label}
                        <div className="num text-[11.5px] text-mist">
                          {l.sku ?? "No SKU"} · {l.receivedOnPo}/{l.ordered} received on PO
                        </div>
                      </td>
                      <td className="r num">{formatNumber(l.quantity)}</td>
                      <td className="r num">{formatMYR(l.unitCostMyr)}</td>
                      <td className="r num">{landed(i) ? formatMYR(landed(i)) : "—"}</td>
                      <td className="r num font-semibold">{formatMYR(unit)}</td>
                      <td className="r num">{formatMYR(unit * l.quantity)}</td>
                    </tr>
                  );
                })}
                <tr className="font-semibold">
                  <td>Total</td>
                  <td className="r num">{formatNumber(lines.reduce((a, l) => a + l.quantity, 0))}</td>
                  <td className="r num">{formatMYR(goods)}</td>
                  <td className="r num">{chargeTotal ? formatMYR(chargeTotal) : "—"}</td>
                  <td />
                  <td className="r num">{formatMYR(goods + (previewError ? 0 : chargeTotal))}</td>
                </tr>
              </tbody>
            </Table>
          </CardBody>
        </Card>
        <div className="space-y-5">
          <Card>
            <CardHeader title="Landed charges" />
            <CardBody className={charges.length ? "p-0" : undefined}>
              {charges.length === 0 ? (
                <p className="text-[12.5px] text-mist">No freight, duty or other charges were added.</p>
              ) : (
                <Table>
                  <tbody>
                    {charges.map((c) => (
                      <tr key={c.id}>
                        <td>
                          {CHARGE[c.chargeType] ?? c.chargeType}
                          <div className="text-[11.5px] text-mist">
                            {c.description ? `${c.description} · ` : ""}by {c.allocationMethod}
                            {c.supplier ? ` · ${c.supplier}` : ""}
                          </div>
                        </td>
                        <td className="r num">{formatMYR(c.amount)}</td>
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
                  { label: "Warehouse", value: `${warehouse.name}${warehouse.type === "shopify_location" ? " (Shopify location)" : ""}` },
                  { label: "Posted", value: grn.postedAt ? formatDateTime(grn.postedAt) : null },
                  { label: "Note", value: grn.note ? <span className="whitespace-pre-line">{grn.note}</span> : null },
                  {
                    label: "Invoices",
                    value: d.invoices.length ? (
                      <span className="flex flex-wrap gap-2">
                        {d.invoices.map((i) => (
                          <Link key={i.id} href={`/purchasing/invoices/${i.id}`} className="num hover:underline">
                            {i.internalNo} <Badge tone={invoiceTone(i.status)}>{label(i.status)}</Badge>
                          </Link>
                        ))}
                      </span>
                    ) : null,
                  },
                ]}
              />
            </CardBody>
          </Card>
        </div>
      </div>
    </div>
  );
}
