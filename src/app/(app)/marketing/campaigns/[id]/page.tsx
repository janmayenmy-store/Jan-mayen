import Link from "next/link";
import { notFound } from "next/navigation";
import { Pencil } from "lucide-react";
import { MultiColumnChart } from "@/components/charts/charts";
import { KpiCard } from "@/components/charts/kpi";
import { ActionButton } from "@/components/forms/action-button";
import { ChecklistPicker } from "@/components/forms/checklist-picker";
import { CsvUpload } from "@/components/forms/csv-upload";
import { EntityForm } from "@/components/forms/entity-form";
import { Badge, Card, CardBody, CardHeader, DefinitionList, EmptyState, LinkButton, Notice, Table } from "@/components/ui";
import { requireUser } from "@/lib/auth/session";
import { can } from "@/lib/auth/rbac";
import { formatDate, formatDateTime, localDate } from "@/lib/dates";
import { formatMYR, formatNumber, formatPct } from "@/lib/money";
import { campaignPerformance } from "@/lib/services/analytics/marketing";
import {
  CAMPAIGN_STATUS_LABEL,
  attributionOverlaps,
  attributionWindow,
  campaignDaily,
  campaignExpenses,
  campaignOrders,
  campaignPosts,
  campaignProductIds,
  campaignProductSales,
  campaignTrafficRows,
  getCampaign,
  productOptions,
  type CampaignStatus,
} from "@/lib/services/marketing";
import { serviceLabel } from "@/lib/services/social-queries";

export const metadata = { title: "Campaign" };

const STATUS_TONE: Record<string, "positive" | "info" | "neutral" | "caution"> = { active: "positive", planned: "info", completed: "neutral", cancelled: "caution" };
const n = (v: number | null) => (v === null ? "—" : formatNumber(v));

export default async function CampaignPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireUser("marketing.view");
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const c = await getCampaign(id);
  if (!c) notFound();
  const manage = can(user.role, "marketing.manage");
  const fin = can(user.role, "dashboard.financials") || can(user.role, "reports.financial");
  const canExpense = can(user.role, "accounting.manage");
  const canLedger = can(user.role, "accounting.view");
  const [[perf], orders, daily, expenses, posts, productSales, productIds, products, traffic, overlaps] = await Promise.all([
    campaignPerformance({ ids: [id] }),
    campaignOrders(c),
    campaignDaily(c),
    campaignExpenses(id),
    campaignPosts(id),
    campaignProductSales(c),
    campaignProductIds(id),
    manage ? productOptions() : Promise.resolve([]),
    campaignTrafficRows(id),
    attributionOverlaps(c),
  ]);
  const w = attributionWindow(c);
  const hasRule = Boolean(c.utmCampaign) || c.discountCodes.length > 0;
  const today = localDate();
  const exampleUrl = c.utmCampaign ? `https://your-store/products/…?utm_source=instagram&utm_medium=social&utm_campaign=${encodeURIComponent(c.utmCampaign)}` : null;
  const trafficTotal = traffic.reduce((a, t) => a + t.sessions, 0);

  return (
    <div className="space-y-6">
      <Link href="/marketing/campaigns" className="text-[12.5px] text-mist hover:text-ink">
        ← Campaigns
      </Link>

      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-[20px] font-semibold tracking-tight text-ink">{c.name}</h2>
            <Badge tone={STATUS_TONE[c.status]}>{CAMPAIGN_STATUS_LABEL[c.status as CampaignStatus] ?? c.status}</Badge>
          </div>
          <p className="mt-1 text-[12.5px] text-mist">
            <span className="num">{c.code}</span> · {formatDate(c.startDate)} – {c.endDate ? formatDate(c.endDate) : "open"}
            {c.channels.length ? ` · ${c.channels.join(", ")}` : ""}
          </p>
        </div>
        {manage && (
          <div className="flex flex-wrap items-center gap-2">
            <LinkButton href={`/marketing/campaigns/${id}/edit`}>
              <Pencil size={14} aria-hidden /> Edit
            </LinkButton>
            {expenses.length === 0 && (
              <ActionButton url={`/api/marketing/campaigns/${id}`} method="DELETE" confirm={`Delete ${c.name}? Linked posts are unlinked. This cannot be undone.`} variant="ghost">
                Delete
              </ActionButton>
            )}
          </div>
        )}
      </div>

      {!hasRule && (
        <Notice tone="caution" title="No sales can be attributed yet">
          Add a UTM campaign value or discount codes{manage ? " (Edit)" : ""}. Without one, this campaign shows spend and engagement only. Orders are never assigned to a campaign by date or guesswork.
        </Notice>
      )}
      {overlaps.length > 0 && (
        <Notice tone="caution" title="Shared attribution keys">
          {overlaps.map((o) => (
            <div key={o.id}>
              Shares {o.shared.join(", ")} with{" "}
              <Link href={`/marketing/campaigns/${o.id}`} className="font-semibold underline">
                {o.name}
              </Link>{" "}
              over overlapping dates; matching orders count for both campaigns.
            </div>
          ))}
        </Notice>
      )}
      {c.status === "planned" && c.startDate <= today && <Notice tone="info">This campaign has started but is still marked Planned. Orders are attributed by date either way.</Notice>}

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-5">
        <KpiCard label="Spend" value={formatMYR(perf.spend)} hint={perf.budget ? `${formatPct(perf.budgetUtilisation ?? 0)} of ${formatMYR(perf.budget)} budget` : "No budget set"} />
        <KpiCard label="Attributed net sales" value={formatMYR(perf.attributedNetSales)} hint={`${formatNumber(perf.attributedOrders)} orders · ${perf.newCustomers} new customer${perf.newCustomers === 1 ? "" : "s"}`} />
        <KpiCard label="ROAS" value={perf.roas === null ? "—" : `${perf.roas.toFixed(2)}×`} hint={perf.spend > 0 ? "Attributed net sales ÷ spend" : "Needs linked spend"} />
        <KpiCard label="Cost per order (CPA)" value={perf.cpa === null ? "—" : formatMYR(perf.cpa)} hint={perf.cpa === null ? (perf.spend > 0 ? "No attributed orders yet" : "Needs linked spend") : "Spend ÷ attributed orders"} />
        {fin ? (
          <KpiCard label="Attributed gross profit" value={formatMYR(perf.attributedGrossProfit)} hint={perf.attributedNetSales ? `${formatPct(perf.attributedGrossProfit / perf.attributedNetSales)} margin · before spend` : "Net sales − cost of goods"} />
        ) : (
          <KpiCard label="Sessions" value={n(perf.sessions)} hint={perf.conversionRate === null ? "Entered or imported below" : `${formatPct(perf.conversionRate)} of sessions ordered`} />
        )}
      </div>

      <div className="grid gap-6 xl:grid-cols-3">
        <Card className="xl:col-span-2">
          <CardHeader
            title="Attributed sales and spend by day"
            description={`${formatDate(w.start)} – ${formatDate(w.end < today ? w.end : today)}${c.endDate ? " (includes the 7-day grace period)" : ""} · both in RM`}
          />
          <CardBody>
            {daily.some((d) => d.sales || d.spend) ? (
              <MultiColumnChart
                fmt="myr"
                data={daily}
                series={[
                  { key: "sales", label: "Attributed net sales" },
                  { key: "spend", label: "Spend" },
                ]}
              />
            ) : (
              <p className="py-10 text-center text-[12.5px] text-mist">No attributed orders or linked spend yet.</p>
            )}
          </CardBody>
        </Card>
        <Card>
          <CardHeader title="Activity (not sales)" description="Context for the campaign; none of these are counted as sales" />
          <CardBody>
            <DefinitionList
              items={[
                { label: "Posts linked", value: formatNumber(perf.posts) },
                { label: "Engagements", value: formatNumber(perf.engagements) },
                { label: "Reach", value: n(perf.reach) },
                { label: "Views", value: n(perf.views) },
                { label: "Sessions", value: n(perf.sessions) },
                { label: "Orders per session", value: perf.conversionRate === null ? "—" : formatPct(perf.conversionRate) },
              ]}
            />
            <p className="mt-4 text-[11.5px] text-mist">Reach and views are summed per post and can count the same person more than once. Empty means no post reported the metric.</p>
          </CardBody>
        </Card>
      </div>

      <div className="grid gap-6 xl:grid-cols-2">
        <Card>
          <CardHeader title="Attribution rule" />
          <CardBody className="space-y-4">
            <DefinitionList
              items={[
                { label: "UTM campaign", value: c.utmCampaign ? <span className="font-mono">{c.utmCampaign}</span> : "—" },
                { label: "Discount codes", value: c.discountCodes.length ? <span className="font-mono">{c.discountCodes.join(", ")}</span> : "—" },
                {
                  label: "Orders counted",
                  value: c.endDate ? `${formatDate(w.start)} to ${formatDate(w.end)}` : `From ${formatDate(w.start)}; until 7 days after the end date once one is set`,
                },
                { label: "Buffer tags", value: c.bufferTagIds.length ? `${c.bufferTagIds.length} tag${c.bufferTagIds.length === 1 ? "" : "s"}` : "—" },
                { label: "Objective", value: c.objective ?? "—" },
                { label: "Target audience", value: c.targetAudience ?? "—" },
              ]}
            />
            {exampleUrl && (
              <div className="rounded-[12px] bg-fog px-3.5 py-2.5 text-[11.5px] text-graphite">
                <div className="mb-0.5 font-semibold text-ink">Tag every link like this</div>
                <span className="break-all font-mono">{exampleUrl}</span>
              </div>
            )}
            {c.notes && <p className="whitespace-pre-line text-[12.5px] text-graphite">{c.notes}</p>}
          </CardBody>
        </Card>

        <Card>
          <CardHeader
            title="Spend"
            description={`${expenses.filter((e) => e.status === "posted").length} posted expense(s) linked · ${formatMYR(perf.spend)}`}
            actions={canExpense ? <Link href="/accounting/expenses/new" className="text-[12px] font-medium text-graphite hover:text-ink">Record expense →</Link> : undefined}
          />
          <CardBody className="p-0">
            {expenses.length === 0 ? (
              <EmptyState title="No spend linked" description="Ad invoices, influencer fees and production costs are recorded in Accounting → Expenses with this campaign selected." />
            ) : (
              <Table>
                <thead>
                  <tr>
                    <th>Expense</th>
                    <th>Category</th>
                    <th className="r">Total</th>
                  </tr>
                </thead>
                <tbody>
                  {expenses.map((e) => (
                    <tr key={e.id} className={e.status === "void" ? "opacity-60" : undefined}>
                      <td>
                        {canLedger && e.journalId ? (
                          <Link href={`/accounting/journal/${e.journalId}`} className="num font-semibold hover:underline">
                            {e.expenseNo}
                          </Link>
                        ) : (
                          <span className="num font-semibold">{e.expenseNo}</span>
                        )}
                        {e.status === "void" && (
                          <Badge tone="neutral" className="ml-2">
                            Void
                          </Badge>
                        )}
                        <div className="text-[12px] text-graphite">{e.description}</div>
                        <div className="text-[11.5px] text-mist">
                          {formatDate(e.date)}
                          {e.payee ? ` · ${e.payee}` : ""}
                        </div>
                      </td>
                      <td className="text-[12.5px]">{e.category}</td>
                      <td className="r num">{formatMYR(e.total)}</td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            )}
          </CardBody>
        </Card>
      </div>

      <Card>
        <CardHeader
          title="Attributed orders"
          description={orders.total ? `${formatNumber(orders.total)} order${orders.total === 1 ? "" : "s"}${orders.total > orders.rows.length ? `; latest ${orders.rows.length} shown` : ""}` : "Orders matching the rule above"}
        />
        <CardBody className="p-0">
          {orders.rows.length === 0 ? (
            <EmptyState title="No attributed orders" description={hasRule ? "No order in the window carries the UTM value or used the codes yet." : "Set a UTM campaign value or discount codes first."} />
          ) : (
            <Table>
              <thead>
                <tr>
                  <th>Order</th>
                  <th>Matched by</th>
                  <th>Source</th>
                  <th className="r">Net sales</th>
                  {fin && <th className="r">Gross profit</th>}
                </tr>
              </thead>
              <tbody>
                {orders.rows.map((o) => (
                  <tr key={o.id}>
                    <td>
                      <Link href={`/orders/${o.id}`} className="num font-semibold hover:underline">
                        {o.orderNumber}
                      </Link>
                      <div className="text-[11.5px] text-mist">
                        {formatDateTime(o.processedAt)}
                        {o.newCustomer ? " · new customer" : ""}
                      </div>
                    </td>
                    <td className="text-[12.5px]">
                      <div className="flex flex-wrap items-center gap-1.5">
                        {o.byUtm && <Badge tone="info">UTM</Badge>}
                        {o.matchedCodes.map((code) => (
                          <Badge key={code} tone="neutral">
                            {code}
                          </Badge>
                        ))}
                        {o.inGrace && <span className="text-[11px] text-mist">after end date</span>}
                      </div>
                    </td>
                    <td className="text-[12px] text-graphite">{[o.utmSource, o.utmMedium].filter(Boolean).join(" / ") || "—"}</td>
                    <td className="r num">{formatMYR(o.net)}</td>
                    {fin && <td className="r num">{formatMYR(o.grossProfit)}</td>}
                  </tr>
                ))}
              </tbody>
            </Table>
          )}
        </CardBody>
      </Card>

      <Card>
        <CardHeader title="Social posts" description={c.bufferTagIds.length ? "Linked by Buffer tag or by hand on the post" : "Link posts by Buffer tag (Edit) or from each post's page"} />
        <CardBody className="p-0">
          {posts.length === 0 ? (
            <EmptyState title="No posts linked" description="Posts synced from Buffer with this campaign's tags are linked automatically; others can be linked from Social Media Analytics → Posts." />
          ) : (
            <Table>
              <thead>
                <tr>
                  <th>Post</th>
                  <th className="r">Reach</th>
                  <th className="r">Views</th>
                  <th className="r">Clicks</th>
                  <th className="r">Engagements</th>
                  <th className="r">Eng. rate</th>
                </tr>
              </thead>
              <tbody>
                {posts.map((p) => (
                  <tr key={p.id}>
                    <td className="max-w-[420px]">
                      <Link href={`/social/posts/${p.id}`} className="line-clamp-2 text-[12.5px] font-medium hover:underline">
                        {p.text?.trim() || "(no text)"}
                      </Link>
                      <div className="text-[11.5px] text-mist">
                        {serviceLabel(p.service)} · {p.channel} · {p.sentAt ? formatDateTime(p.sentAt) : "—"}
                        {p.format ? ` · ${p.format}` : ""}
                        {!p.hasMetrics ? " · metrics not yet reported" : ""}
                        {p.sentAt && (localDate(new Date(p.sentAt)) < c.startDate || (c.endDate && localDate(new Date(p.sentAt)) > c.endDate)) ? " · outside the campaign dates" : ""}
                      </div>
                    </td>
                    <td className="r num">{n(p.reach)}</td>
                    <td className="r num">{n(p.views)}</td>
                    <td className="r num">{n(p.clicks)}</td>
                    <td className="r num">{formatNumber(p.engagements)}</td>
                    <td className="r num">{p.engagementRate === null ? "—" : formatPct(p.engagementRate)}</td>
                  </tr>
                ))}
              </tbody>
            </Table>
          )}
        </CardBody>
      </Card>

      <div className="grid gap-6 xl:grid-cols-2">
        <Card>
          <CardHeader
            title="Featured products"
            description={`Units sold from all orders during the campaign (${productSales.days} days) next to the ${productSales.days} days before. A comparison, not attribution.`}
          />
          <CardBody className="space-y-5">
            {productSales.rows.length === 0 ? (
              <p className="text-[12.5px] text-mist">No products linked to this campaign.</p>
            ) : (
              <Table>
                <thead>
                  <tr>
                    <th>Product</th>
                    <th className="r">Units before</th>
                    <th className="r">Units during</th>
                    <th className="r">Sales during</th>
                  </tr>
                </thead>
                <tbody>
                  {productSales.rows.map((p) => (
                    <tr key={p.id}>
                      <td>
                        <Link href={`/products/${p.id}`} className="font-medium hover:underline">
                          {p.title}
                        </Link>
                      </td>
                      <td className="r num">{formatNumber(p.unitsBefore)}</td>
                      <td className="r num">{formatNumber(p.units)}</td>
                      <td className="r num">{formatMYR(p.sales)}</td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            )}
            {manage && (
              <details className="rounded-[14px] border border-line px-4 py-3">
                <summary className="cursor-pointer text-[12.5px] font-semibold text-ink">Choose products</summary>
                <div className="mt-3">
                  <ChecklistPicker url={`/api/marketing/campaigns/${id}/products`} options={products} selected={productIds} submitLabel="Save products" searchPlaceholder="Search products" />
                </div>
              </details>
            )}
          </CardBody>
        </Card>

        <Card>
          <CardHeader title="Sessions" description="Visits from the campaign's links, entered by hand or imported from Shopify Analytics or Google Analytics. Used only for orders per session." />
          <CardBody className="space-y-5">
            {traffic.length === 0 ? (
              <p className="text-[12.5px] text-mist">No sessions recorded. The ERP does not read sessions from Shopify automatically; enter or import them here.</p>
            ) : (
              <div className="max-h-56 overflow-y-auto">
                <Table>
                  <thead>
                    <tr>
                      <th>Date</th>
                      <th>Source</th>
                      <th className="r">Sessions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {[...traffic].reverse().map((t) => (
                      <tr key={t.trafficDate}>
                        <td>{formatDate(t.trafficDate)}</td>
                        <td className="text-[12px] text-graphite">{t.source === "csv" ? "CSV import" : t.source === "manual" ? "Entered" : t.source}</td>
                        <td className="r num">{formatNumber(t.sessions)}</td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr>
                      <td colSpan={2} className="font-semibold">
                        Total
                      </td>
                      <td className="r num font-semibold">{formatNumber(trafficTotal)}</td>
                    </tr>
                  </tfoot>
                </Table>
              </div>
            )}
            {manage && (
              <>
                <EntityForm
                  url={`/api/marketing/campaigns/${id}/traffic`}
                  submitLabel="Save sessions"
                  initial={{ date: today }}
                  fields={[
                    { name: "date", label: "Date", type: "date", required: true },
                    { name: "sessions", label: "Sessions", type: "number", required: true, min: 0, step: "1" },
                  ]}
                />
                <div className="border-t border-line pt-4">
                  <div className="mb-2 text-[12.5px] font-semibold text-ink">Import a CSV</div>
                  <p className="mb-3 text-[11.5px] text-mist">Columns: a date and sessions (one row per day). A date already entered is replaced.</p>
                  <CsvUpload url={`/api/marketing/campaigns/${id}/traffic`} field="csv" />
                </div>
              </>
            )}
          </CardBody>
        </Card>
      </div>
    </div>
  );
}
