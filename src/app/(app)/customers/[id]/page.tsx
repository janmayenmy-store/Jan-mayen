import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { BarList } from "@/components/charts/kpi";
import { Badge, Card, CardBody, CardHeader, DefinitionList, EmptyState, Stat, Table } from "@/components/ui";
import { requireUser } from "@/lib/auth/session";
import { can } from "@/lib/auth/rbac";
import { formatDate, formatDateTime } from "@/lib/dates";
import { formatMYR, formatNumber } from "@/lib/money";
import { financialTone, fulfilmentTone, label } from "@/lib/status";
import { SEGMENT_RULES } from "@/lib/services/crm";
import { customerDetail } from "@/lib/services/customers";
import { customerEinvoiceDetails } from "@/lib/services/einvoices";
import { SectionedForm } from "@/components/forms/sectioned-form";
import { ID_TYPE_LABELS, ID_TYPES } from "@/lib/einvoice/codes";
import { flattenProfile } from "@/lib/einvoice/profile-store";
import { segmentTone } from "../tones";

export const metadata = { title: "Customer" };

export default async function CustomerPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireUser("customers.view");
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const pii = can(user.role, "customers.pii");
  const c = await customerDetail(id, pii);
  if (!c) notFound();
  const location = [c.city, c.state, c.country].filter(Boolean).join(", ");
  // The buyer's e-Invoice details are personal data: only roles that see customer details and the accounts see them.
  const einvoiceAccess = pii && can(user.role, "accounting.view");
  const einvoiceEdit = einvoiceAccess && can(user.role, "accounting.manage");
  const einv = einvoiceAccess ? await customerEinvoiceDetails(id) : null;

  return (
    <div className="space-y-6">
      <div>
        <Link href="/customers" className="mb-3 inline-flex items-center gap-1.5 text-[12.5px] text-graphite hover:text-ink">
          <ArrowLeft size={14} aria-hidden /> Customers
        </Link>
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="text-[30px] font-bold leading-tight tracking-[-0.025em] text-ink">{c.name}</h1>
          <Badge tone={segmentTone(c.segment)}>{c.segment ?? "Not calculated"}</Badge>
          {c.marketingState === "SUBSCRIBED" && <Badge tone="positive">Email subscriber</Badge>}
        </div>
        <p className="mt-1 text-[13px] text-graphite">
          {location || "Location not recorded"}
          {c.createdAtSource && ` · customer since ${formatDate(c.createdAtSource)}`}
          {c.segment && SEGMENT_RULES[c.segment as keyof typeof SEGMENT_RULES] && <span className="text-mist"> · {SEGMENT_RULES[c.segment as keyof typeof SEGMENT_RULES]}</span>}
        </p>
      </div>

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-5">
        <Stat label="Orders" value={formatNumber(c.orders)} />
        <Stat label="Spent" value={formatMYR(c.spent)} />
        <Stat label="Average order" value={c.orders ? formatMYR(c.aov) : "—"} />
        <Stat label="CLV estimate" value={c.clv === null ? "—" : formatMYR(c.clv)} />
        <Stat label="Last order" value={c.lastOrderAt ? formatDate(c.lastOrderAt) : "Never"} />
      </div>

      <div className="grid gap-6 xl:grid-cols-[1.6fr_1fr]">
        <Card>
          <CardHeader title="Orders" description="Net = product sales after discounts + shipping charged, excluding tax, minus refunds." />
          <CardBody className="overflow-x-auto p-0">
            {c.orderHistory.length === 0 ? (
              <EmptyState title="No orders" description="This customer has no synced orders." />
            ) : (
              <Table>
                <thead>
                  <tr>
                    <th>Order</th>
                    <th>Date</th>
                    <th>Payment</th>
                    <th>Fulfilment</th>
                    <th className="r">Units</th>
                    <th className="r">Net</th>
                    <th>Source</th>
                  </tr>
                </thead>
                <tbody>
                  {c.orderHistory.map((o) => (
                    <tr key={o.id} className={o.cancelled || o.excluded ? "opacity-60" : undefined}>
                      <td>
                        <Link href={`/orders/${o.id}`} className="font-semibold hover:underline">
                          {o.orderNumber}
                        </Link>
                        {o.discountCodes.length > 0 && <div className="text-[11px] text-mist">{o.discountCodes.join(", ")}</div>}
                      </td>
                      <td className="whitespace-nowrap text-[12.5px]" title={formatDateTime(o.processedAt)}>{formatDate(o.processedAt)}</td>
                      <td>
                        {o.cancelled ? <Badge tone="negative">Cancelled</Badge> : o.excluded ? <Badge>Excluded</Badge> : <Badge tone={financialTone(o.financialStatus)}>{label(o.financialStatus ?? "—")}</Badge>}
                      </td>
                      <td>{o.cancelled ? <span className="text-mist">—</span> : <Badge tone={fulfilmentTone(o.fulfillmentStatus)}>{label(o.fulfillmentStatus ?? "UNFULFILLED")}</Badge>}</td>
                      <td className="r num">{formatNumber(o.units)}</td>
                      <td className="r num">
                        {o.cancelled || o.excluded ? <span className="text-mist">Not counted</span> : formatMYR(o.netRevenue)}
                        {o.refunded > 0 && !o.cancelled && <div className="text-[11px] text-negative">−{formatMYR(o.refunded)} refunded</div>}
                      </td>
                      <td className="text-[12.5px]">
                        {o.source ?? <span className="text-mist">Not tracked</span>}
                        {o.campaign && <div className="text-[11px] text-mist">{o.campaign}</div>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            )}
          </CardBody>
        </Card>

        <div className="space-y-6">
          <Card>
            <CardHeader title="Details" />
            <CardBody>
              <DefinitionList
                items={[
                  ...(pii
                    ? [
                        { label: "Email", value: c.email },
                        { label: "Phone", value: c.phone },
                        { label: "Postcode", value: c.postcode },
                        { label: "Tax ID (e-Invoice)", value: c.taxId },
                        { label: "Shopify note", value: c.note ? <span className="whitespace-pre-line">{c.note}</span> : null },
                      ]
                    : []),
                  { label: "Email marketing", value: c.marketingState ? `${label(c.marketingState)}${c.marketingConsentAt ? ` since ${formatDate(c.marketingConsentAt)}` : ""}` : "Not recorded" },
                  { label: "Buys mostly", value: c.preferredCategory },
                  { label: "RFM score", value: c.rfm ? <span title="Recency, frequency, monetary; 5 = best">{c.rfm}</span> : null },
                  { label: "First order", value: c.firstOrderAt ? formatDate(c.firstOrderAt) : null },
                  { label: "Tags", value: c.tags.length ? c.tags.join(", ") : null },
                  { label: "Metrics updated", value: c.metricsUpdatedAt ? formatDateTime(c.metricsUpdatedAt) : "Not yet" },
                  { label: "Synced from Shopify", value: c.syncedAt ? formatDateTime(c.syncedAt) : null },
                ]}
              />
              {!pii && <p className="mt-3 text-[12px] text-mist">Name and contact details are hidden for your role.</p>}
            </CardBody>
          </Card>

          {einv && (
            <Card>
              <CardHeader
                title="e-Invoice details"
                description="For a buyer who asks for an individual e-Invoice: their TIN and the details they gave. Orders from a customer with a TIN can get their own e-Invoice; all others go in the month's consolidated e-Invoice. Stored encrypted; Shopify is not changed."
              />
              <CardBody>
                <SectionedForm
                  url={`/api/customers/${id}/einvoice`}
                  method="PUT"
                  readOnly={!einvoiceEdit}
                  submitLabel="Save e-Invoice details"
                  initial={{ taxId: einv.taxId, ...flattenProfile(einv.profile) }}
                  sections={[
                    {
                      title: "Identity",
                      fields: [
                        { name: "taxId", label: "TIN", hint: "e.g. IG12345678090 for an individual, C… for a company" },
                        { name: "einvoiceProfile.name", label: "Name on e-Invoice", hint: "Blank: the Shopify name" },
                        { name: "einvoiceProfile.idType", label: "ID type", type: "select", options: ID_TYPES.map((t) => ({ value: t, label: ID_TYPE_LABELS[t] })) },
                        { name: "einvoiceProfile.idNumber", label: "ID number" },
                        { name: "einvoiceProfile.sstNo", label: "SST no.", hint: "Blank if none" },
                      ],
                    },
                    {
                      title: "Contact and address",
                      description: "Blank fields use the Shopify customer record where it has them.",
                      fields: [
                        { name: "einvoiceProfile.email", label: "Email" },
                        { name: "einvoiceProfile.phone", label: "Phone" },
                        { name: "einvoiceProfile.address.line0", label: "Address line 1" },
                        { name: "einvoiceProfile.address.line1", label: "Address line 2" },
                        { name: "einvoiceProfile.address.postcode", label: "Postcode" },
                        { name: "einvoiceProfile.address.city", label: "City" },
                        { name: "einvoiceProfile.address.state", label: "State" },
                        { name: "einvoiceProfile.address.country", label: "Country (3-letter)", placeholder: "MYS" },
                      ],
                    },
                  ]}
                />
              </CardBody>
            </Card>
          )}

          <Card>
            <CardHeader title="What they buy" description="Units kept after returns, counted orders only." />
            <CardBody className="space-y-5">
              {c.products.length === 0 ? (
                <p className="text-[12.5px] text-mist">No purchases yet.</p>
              ) : (
                <BarList items={c.products.map((p) => ({ label: p.title, value: p.units, href: `/products/${p.productId}`, sub: formatMYR(p.spent) }))} format={(v) => `${formatNumber(v)} unit${v === 1 ? "" : "s"}`} />
              )}
              {(c.sizes.length > 0 || c.colors.length > 0) && (
                <div className="grid gap-4 sm:grid-cols-2">
                  <div>
                    <h3 className="mb-2 text-[12px] font-semibold text-graphite">Sizes</h3>
                    <BarList items={c.sizes.map((s) => ({ label: s.label, value: s.units }))} format={(v) => formatNumber(v)} emptyText="No size data" />
                  </div>
                  <div>
                    <h3 className="mb-2 text-[12px] font-semibold text-graphite">Colours</h3>
                    <BarList items={c.colors.map((s) => ({ label: s.label, value: s.units }))} format={(v) => formatNumber(v)} emptyText="No colour data" />
                  </div>
                </div>
              )}
            </CardBody>
          </Card>

          <Card>
            <CardHeader title="Where orders came from" description="UTM tags or referrer recorded by Shopify on each order. Orders without either are shown as not tracked." />
            <CardBody>
              <BarList items={c.sources.map((s) => ({ label: s.label, value: s.orders, sub: formatMYR(s.revenue) }))} format={(v) => `${formatNumber(v)} order${v === 1 ? "" : "s"}`} emptyText="No counted orders." />
            </CardBody>
          </Card>
        </div>
      </div>
    </div>
  );
}
