import Link from "next/link";
import { notFound } from "next/navigation";
import { asc, eq, and, sql } from "drizzle-orm";
import { ActionButton } from "@/components/forms/action-button";
import { EntityForm } from "@/components/forms/entity-form";
import { Badge, Card, CardBody, CardHeader, DefinitionList, Notice, PageHeader, Table } from "@/components/ui";
import { requireUser } from "@/lib/auth/session";
import { can } from "@/lib/auth/rbac";
import { db, schema } from "@/lib/db";
import { formatDate, formatDateTime } from "@/lib/dates";
import { formatMYR, formatNumber, formatPct } from "@/lib/money";
import { einvoicesForOrder } from "@/lib/services/einvoices";
import { orderProfit } from "@/lib/services/orders";
import { financialTone, fulfilmentTone, label } from "@/lib/status";

export default async function OrderPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireUser("orders.view");
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/.test(id)) notFound();
  const [o] = await db().select().from(schema.orders).where(eq(schema.orders.id, id));
  if (!o) notFound();
  const pii = can(user.role, "customers.pii");
  const fin = can(user.role, "dashboard.financials");
  const manage = can(user.role, "orders.manage");
  const warnings = ((o.raw as { warnings?: string[] } | null)?.warnings ?? []).filter((w) => typeof w === "string");
  const [lines, refunds, txns, fulfils, customer, profit, entries, einv] = await Promise.all([
    db().select().from(schema.orderLines).where(eq(schema.orderLines.orderId, id)).orderBy(asc(schema.orderLines.title)),
    db().select().from(schema.orderRefunds).where(eq(schema.orderRefunds.orderId, id)).orderBy(asc(schema.orderRefunds.refundedAt)),
    db().select().from(schema.orderTransactions).where(eq(schema.orderTransactions.orderId, id)).orderBy(asc(schema.orderTransactions.processedAt)),
    db().select().from(schema.fulfillments).where(eq(schema.fulfillments.orderId, id)),
    o.customerId ? db().select().from(schema.customers).where(eq(schema.customers.id, o.customerId)).then((r) => r[0] ?? null) : null,
    fin ? orderProfit(id) : null,
    can(user.role, "accounting.view") && o.shopifyId
      ? db()
          .select({ id: schema.journalEntries.id, entryNo: schema.journalEntries.entryNo, entryDate: schema.journalEntries.entryDate, description: schema.journalEntries.description, status: schema.journalEntries.status, amount: sql<string>`(SELECT SUM(jl.debit) FROM journal_lines jl WHERE jl.journal_entry_id = "journal_entries"."id")` })
          .from(schema.journalEntries)
          .where(and(eq(schema.journalEntries.sourceType, "shopify_order"), eq(schema.journalEntries.sourceId, o.shopifyId)))
          .orderBy(asc(schema.journalEntries.entryDate))
      : [],
    can(user.role, "accounting.view") ? einvoicesForOrder(id, o.processedAt) : null,
  ]);

  return (
    <>
      <PageHeader
        eyebrow={<Link href="/orders">Orders</Link>}
        title={`Order ${o.orderNumber}`}
        description={`${formatDateTime(o.processedAt)} · ${o.channel.replace(/_/g, " ")}${o.sourceName ? ` (${o.sourceName})` : ""}`}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {o.cancelledAt ? <Badge tone="negative">Cancelled</Badge> : <Badge tone={financialTone(o.financialStatus)}>{label(o.financialStatus)}</Badge>}
            <Badge tone={fulfilmentTone(o.fulfillmentStatus)}>{label(o.fulfillmentStatus ?? "UNFULFILLED")}</Badge>
            {manage && o.shopifyId && (
              <ActionButton url={`/api/orders/${o.id}/resync`} size="sm">
                Re-sync from Shopify
              </ActionButton>
            )}
          </div>
        }
      />
      {o.isExcluded && (
        <div className="mb-4">
          <Notice tone="caution" title="Excluded from reporting">
            {o.excludedReason ?? "This order is not counted in sales figures."}
          </Notice>
        </div>
      )}
      {warnings.length > 0 && (
        <div className="mb-4">
          <Notice tone="caution" title="Check this order against Shopify">
            <ul className="list-disc pl-4">
              {warnings.map((w) => (
                <li key={w}>{w}</li>
              ))}
            </ul>
          </Notice>
        </div>
      )}
      <div className="grid gap-4 xl:grid-cols-3">
        <Card className="xl:col-span-2">
          <CardHeader title="Items" />
          <CardBody className="overflow-x-auto p-0">
            <Table>
              <thead>
                <tr>
                  <th>Item</th>
                  <th>SKU</th>
                  <th className="r">Qty</th>
                  <th className="r">Unit price</th>
                  <th className="r">Discount</th>
                  <th className="r">Net</th>
                  {fin && (
                    <>
                      <th className="r">Unit cost</th>
                      <th className="r">COGS</th>
                    </>
                  )}
                </tr>
              </thead>
              <tbody>
                {lines.map((l) => (
                  <tr key={l.id}>
                    <td>
                      {l.productId ? (
                        <Link href={`/products/${l.productId}`} className="hover:underline">
                          {l.title}
                        </Link>
                      ) : (
                        l.title
                      )}
                      {l.variantTitle && <div className="text-[11.5px] text-mist">{l.variantTitle}</div>}
                    </td>
                    <td className="font-mono text-[11.5px]">{l.sku ?? "—"}</td>
                    <td className="r">
                      {formatNumber(l.quantity)}
                      {l.currentQuantity !== l.quantity && <div className="text-[11px] text-mist">{l.currentQuantity} after changes</div>}
                    </td>
                    <td className="r">{formatMYR(l.unitPrice)}</td>
                    <td className="r">{Number(l.discountAmount) ? formatMYR(l.discountAmount) : "—"}</td>
                    <td className="r">{formatMYR(l.netAmount)}</td>
                    {fin && (
                      <>
                        <td className="r">{l.costSource === "missing" ? <Badge tone="caution">No cost</Badge> : formatMYR(l.unitCost)}</td>
                        <td className="r">{formatMYR(l.cogsAmount)}</td>
                      </>
                    )}
                  </tr>
                ))}
              </tbody>
            </Table>
          </CardBody>
        </Card>

        <Card>
          <CardHeader title="Amounts" description={o.taxesIncluded ? "Shopify prices include tax; amounts below exclude it." : "Amounts exclude tax."} />
          <CardBody>
            <DefinitionList
              items={[
                { label: "Gross sales", value: formatMYR(o.grossSales) },
                { label: "Discounts", value: formatMYR(o.discountAmount) },
                { label: "Sales after discounts", value: formatMYR(o.netSales) },
                { label: "Shipping charged", value: formatMYR(o.shippingIncome) },
                ...(Number(o.giftCardSales) ? [{ label: "Gift cards sold (owed until spent, not sales)", value: formatMYR(o.giftCardSales) }] : []),
                { label: "Tax", value: formatMYR(o.totalTax) },
                { label: "Total charged", value: formatMYR(o.totalPrice) },
                { label: "Refunded", value: formatMYR(o.totalRefunded) },
                { label: "Received", value: formatMYR(o.amountReceived) },
                { label: "Discount codes", value: o.discountCodes.join(", ") || "—" },
              ]}
            />
          </CardBody>
        </Card>

        {profit && (
          <Card>
            <CardHeader title="Order profitability" description="Management view" />
            <CardBody>
              <DefinitionList
                items={[
                  { label: "Net sales (after returns)", value: formatMYR(profit.netSales) },
                  { label: "Shipping charged, net of refunds", value: formatMYR(profit.shippingNet) },
                  { label: "Cost of goods sold", value: formatMYR(profit.cogs) },
                  { label: "Gross profit", value: formatMYR(profit.grossProfit) },
                  { label: profit.gatewayFeesEstimated ? "Payment fees (estimated)" : "Payment fees", value: formatMYR(profit.gatewayFees) },
                  { label: "Courier cost", value: profit.courierCost === null ? <span className="text-caution">Not entered</span> : formatMYR(profit.courierCost) },
                  { label: "Contribution", value: <strong className="font-medium">{formatMYR(profit.contribution)}</strong> },
                  { label: "Contribution margin", value: formatPct(profit.contributionMargin) },
                ]}
              />
              {profit.unitsMissingCost > 0 && <p className="mt-2 text-[11.5px] text-caution">{profit.unitsMissingCost} units have no cost, so COGS is understated.</p>}
              {manage && (
                <div className="mt-4 border-t border-line pt-4">
                  <EntityForm url={`/api/orders/${o.id}`} method="PATCH" columns={1} submitLabel="Save courier cost" fields={[{ name: "shippingCost", label: "Courier cost (RM)", type: "money", min: 0, hint: "For this view only. Book the courier invoice as an expense." }]} initial={{ shippingCost: o.shippingCost ?? "" }} />
                </div>
              )}
            </CardBody>
          </Card>
        )}

        <Card>
          <CardHeader title="Customer & delivery" />
          <CardBody>
            <DefinitionList
              items={[
                {
                  label: "Customer",
                  value: customer ? (
                    <Link href={`/customers/${customer.id}`} className="hover:underline">
                      {pii ? [customer.firstName, customer.lastName].filter(Boolean).join(" ") || "Customer" : "View customer"}
                    </Link>
                  ) : (
                    "Guest"
                  ),
                },
                ...(pii ? [{ label: "Email", value: o.email ?? "—" }] : []),
                { label: "Ship to", value: [o.shipCity, o.shipState, o.shipCountry].filter(Boolean).join(", ") || "—" },
                { label: "UTM source / campaign", value: [o.utmSource, o.utmCampaign].filter(Boolean).join(" / ") || "—" },
                { label: "Landing page", value: o.landingPage ? <span className="break-all text-[12px]">{o.landingPage}</span> : "—" },
              ]}
            />
          </CardBody>
        </Card>

        <Card>
          <CardHeader title="Payments" description="Transactions reported by Shopify" />
          <CardBody className="p-0">
            {txns.length === 0 ? (
              <p className="p-5 text-[12.5px] text-mist">No transactions recorded.</p>
            ) : (
              <Table>
                <thead>
                  <tr>
                    <th>Date</th>
                    <th>Type</th>
                    <th>Gateway</th>
                    <th className="r">Amount</th>
                    <th className="r">Fee</th>
                  </tr>
                </thead>
                <tbody>
                  {txns.map((t) => (
                    <tr key={t.id}>
                      <td className="whitespace-nowrap">{formatDateTime(t.processedAt)}</td>
                      <td>
                        {label(t.kind)} <Badge tone={t.status === "SUCCESS" ? "positive" : t.status === "FAILURE" || t.status === "ERROR" ? "negative" : "neutral"}>{label(t.status)}</Badge>
                      </td>
                      <td>{t.gateway ?? "—"}</td>
                      <td className="r">{formatMYR(t.amount)}</td>
                      <td className="r">{Number(t.fee) ? formatMYR(t.fee) : "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            )}
          </CardBody>
        </Card>

        <Card>
          <CardHeader title="Fulfilment & refunds" />
          <CardBody className="space-y-3 text-[12.5px]">
            {fulfils.length === 0 && refunds.length === 0 && <p className="text-mist">No fulfilments or refunds yet.</p>}
            {fulfils.map((f) => (
              <div key={f.id}>
                <div>
                  Fulfilment {label(f.status)} · {formatDate(f.createdAtSource)}
                </div>
                {f.trackingNumber && (
                  <div className="text-graphite">
                    {f.trackingCompany} {f.trackingUrl ? <a href={f.trackingUrl} target="_blank" rel="noopener noreferrer" className="underline">{f.trackingNumber}</a> : f.trackingNumber}
                  </div>
                )}
              </div>
            ))}
            {refunds.map((r) => (
              <div key={r.id}>
                <div>
                  Refund {formatMYR(r.totalRefunded)} · {formatDate(r.refundedAt)}
                </div>
                <div className="text-graphite">
                  Returns {formatMYR(r.returnsAmount)} · shipping {formatMYR(r.shippingRefunded)}
                  {fin && Number(r.cogsReversed) ? ` · cost back to stock ${formatMYR(r.cogsReversed)}` : ""}
                </div>
                {r.note && <div className="text-mist">{r.note}</div>}
              </div>
            ))}
          </CardBody>
        </Card>

        {entries.length > 0 && (
          <Card className="xl:col-span-3">
            <CardHeader
              title="Ledger postings"
              description="Management ledger entries created from this order"
              actions={
                einv?.individual.find((d) => d.kind === "invoice") ? (
                  <Link href={`/accounting/einvoices/${einv.individual.find((d) => d.kind === "invoice")!.id}`} className="text-[12.5px] font-semibold hover:underline">
                    e-Invoice {einv.individual.find((d) => d.kind === "invoice")!.codeNumber}
                  </Link>
                ) : einv?.consolidated && !["draft", "ready"].includes(einv.consolidated.status) ? (
                  <Link href={`/accounting/einvoices/${einv.consolidated.id}`} className="text-[12.5px] font-semibold hover:underline">
                    In consolidated e-Invoice {einv.consolidated.codeNumber}
                  </Link>
                ) : can(user.role, "accounting.manage") && !o.isExcluded ? (
                  <ActionButton url="/api/accounting/einvoices" body={{ type: "order", orderId: o.id }} size="sm">
                    Prepare individual e-Invoice
                  </ActionButton>
                ) : undefined
              }
            />
            <CardBody className="p-0">
              <Table>
                <thead>
                  <tr>
                    <th>Entry</th>
                    <th>Date</th>
                    <th>Description</th>
                    <th>Status</th>
                    <th className="r">Amount</th>
                  </tr>
                </thead>
                <tbody>
                  {entries.map((e) => (
                    <tr key={e.id}>
                      <td>
                        <Link href={`/accounting/journal/${e.id}`} className="hover:underline">
                          {e.entryNo}
                        </Link>
                      </td>
                      <td>{formatDate(e.entryDate)}</td>
                      <td>{e.description}</td>
                      <td>{label(e.status)}</td>
                      <td className="r">{formatMYR(e.amount)}</td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            </CardBody>
          </Card>
        )}
      </div>
    </>
  );
}
