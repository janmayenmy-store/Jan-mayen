import Link from "next/link";
import { KpiCard } from "@/components/charts/kpi";
import { ExportLinks } from "@/components/export-links";
import { ActionButton } from "@/components/forms/action-button";
import { PeriodFilter, SearchBox, SelectFilter } from "@/components/forms/filters";
import { Badge, Card, CardBody, CardHeader, EmptyState, Notice, PageHeader, Pagination, Table, hrefWith } from "@/components/ui";
import { requireUser } from "@/lib/auth/session";
import { can } from "@/lib/auth/rbac";
import { formatDate, formatDateTime, formatPeriod, parsePeriod } from "@/lib/dates";
import { formatMYR, formatNumber, formatPct } from "@/lib/money";
import { pageNumber, readParams, type SearchParams } from "@/lib/page";
import { getSettings } from "@/lib/settings";
import { SEGMENTS, SEGMENT_RULES, MIN_PURCHASERS_FOR_PERCENTILES } from "@/lib/services/crm";
import { customerStates, listCustomers, type CustomerSort } from "@/lib/services/customers";
import { customerOverview, segmentMix } from "@/lib/services/analytics/customers";
import { segmentTone } from "./tones";

export const metadata = { title: "Customers" };

const SORTS: { value: CustomerSort; label: string }[] = [
  { value: "spent", label: "Highest spend" },
  { value: "orders", label: "Most orders" },
  { value: "recent", label: "Latest order" },
  { value: "clv", label: "Highest CLV estimate" },
  { value: "name", label: "Name" },
];

export default async function CustomersPage({ searchParams }: { searchParams: SearchParams }) {
  const user = await requireUser("customers.view");
  const params = await readParams(searchParams);
  const pii = can(user.role, "customers.pii");
  const period = parsePeriod(params, "30d");
  const sort = (SORTS.find((s) => s.value === params.sort)?.value ?? "spent") as CustomerSort;
  const consent = params.consent === "subscribed" || params.consent === "not_subscribed" ? params.consent : undefined;
  const filter = { q: params.q, segment: params.segment, consent, state: params.state, sort, pii } as const;
  const [list, overview, mix, states, crm] = await Promise.all([
    listCustomers({ ...filter, page: pageNumber(params) }),
    customerOverview(period),
    segmentMix(),
    customerStates(),
    getSettings("crm"),
  ]);
  const mixBy = new Map(mix.map((m) => [m.segment, m]));
  const exportQs = new URLSearchParams(Object.entries({ q: params.q, segment: params.segment, consent, state: params.state, sort }).filter((e): e is [string, string] => !!e[1])).toString();
  const base = "/customers";

  return (
    <>
      <PageHeader
        title="Customers"
        description="Customer records come from Shopify and are edited there. Spend, orders and segments are worked out from counted orders (cancelled and excluded orders left out)."
        actions={
          <>
            {can(user.role, "sync.run") && (
              <ActionButton url="/api/sync/crm" body={{}} variant="ghost" size="sm">
                Recalculate segments
              </ActionButton>
            )}
            {can(user.role, "customers.export") && <ExportLinks href={`/api/customers/export?${exportQs}`} formats={["csv", "xlsx"]} />}
          </>
        }
      />

      {!pii && (
        <div className="mb-5">
          <Notice tone="info" title="Personal details hidden">
            Your role sees customers by reference number. Names, emails and phone numbers need the customer personal-data permission.
          </Notice>
        </div>
      )}

      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <PeriodFilter basePath={base} params={params} preset={period.preset} start={period.start} end={period.end} />
        <p className="text-[12px] text-mist">
          {formatPeriod(period)} · segments updated {overview.metricsUpdatedAt ? formatDateTime(overview.metricsUpdatedAt) : "never"}
        </p>
      </div>
      <div className="mb-6 grid gap-4 sm:grid-cols-2 xl:grid-cols-5">
        <KpiCard label="Customers who bought" value={formatNumber(overview.purchasers)} hint={`${formatNumber(overview.totalCustomers)} customer records`} />
        <KpiCard label="New customers" value={formatNumber(overview.newCustomers)} hint="First counted order in the period" />
        <KpiCard label="Repeat purchase rate" value={formatPct(overview.repeatPurchaseRate)} hint={`${formatNumber(overview.repeatPurchasers)} with 2+ orders, all time`} />
        <KpiCard
          label="Retention"
          value={formatPct(overview.retentionRate)}
          hint={overview.previousPeriodBuyers ? `${formatNumber(overview.retainedCustomers)} of ${formatNumber(overview.previousPeriodBuyers)} previous-period buyers ordered again` : "No buyers in the previous period"}
        />
        <KpiCard label="Email subscribers" value={formatNumber(overview.marketingSubscribed)} hint={overview.averageClv !== null ? `Average CLV estimate ${formatMYR(overview.averageClv)}` : "Consent as recorded in Shopify"} />
      </div>

      <Card className="mb-6">
        <CardHeader title="Segments" description="Each customer is in one segment: the first rule that matches, in the order shown in the rules below." />
        <CardBody>
          <div className="flex flex-wrap gap-2">
            <Link href={hrefWith(base, params, { segment: null, page: null })} className={chip(!params.segment)}>
              All <span className="num opacity-70">{formatNumber(overview.totalCustomers)}</span>
            </Link>
            {[...SEGMENTS, ...(mixBy.has("Not calculated") ? ["Not calculated"] : [])].map((s) => {
              const m = mixBy.get(s);
              return (
                <Link key={s} href={hrefWith(base, params, { segment: s, page: null })} className={chip(params.segment === s)} title={SEGMENT_RULES[s as keyof typeof SEGMENT_RULES]}>
                  {s} <span className="num opacity-70">{formatNumber(m?.customers ?? 0)}</span>
                  {m && m.revenue > 0 && <span className="num opacity-70">· {formatMYR(m.revenue)}</span>}
                </Link>
              );
            })}
          </div>
          <details className="mt-4 text-[12.5px] text-graphite">
            <summary className="cursor-pointer font-semibold text-ink">Segment rules</summary>
            <ol className="mt-2 list-decimal space-y-1 pl-5">
              <li>Inactive: last order more than {crm.inactiveDays} days ago.</li>
              <li>At-risk: last order more than {crm.atRiskDays} days ago.</li>
              <li>
                VIP: spent {formatMYR(crm.vipMinSpend)} or more, or in the top {formatPct(crm.vipTopPercent)} by spend (percentage rules apply from {MIN_PURCHASERS_FOR_PERCENTILES} buying customers).
              </li>
              <li>High-value: in the top {formatPct(crm.highValueTopPercent)} by spend.</li>
              <li>New: one order, within the last {crm.newCustomerDays} days.</li>
              <li>Returning: two or more orders.</li>
              <li>One-time: one order, older than {crm.newCustomerDays} days. No purchase: no counted order yet.</li>
            </ol>
            <p className="mt-2 text-mist">Spend = product sales after discounts plus shipping charged, excluding tax, minus refunds. Thresholds are set in Settings → Rules.</p>
          </details>
        </CardBody>
      </Card>

      <div className="mb-4 flex flex-wrap items-center gap-2">
        <SearchBox basePath={base} params={params} placeholder={pii ? "Name, email, phone or city" : "City, state or category"} />
        <SelectFilter basePath={base} params={params} name="state" label="State" options={states.map((s) => ({ value: s.state, label: `${s.state} (${s.n})` }))} />
        <SelectFilter basePath={base} params={params} name="consent" label="Email consent" options={[{ value: "subscribed", label: "Subscribed" }, { value: "not_subscribed", label: "Not subscribed" }]} />
        <SelectFilter basePath={base} params={params} name="sort" label="Sort" emptyLabel="Sort: highest spend" options={SORTS.filter((s) => s.value !== "spent" && (pii || s.value !== "name")).map((s) => ({ value: s.value, label: `Sort: ${s.label.toLowerCase()}` }))} />
      </div>

      <Card>
        <CardBody className="overflow-x-auto p-0">
          {list.rows.length === 0 ? (
            <EmptyState title="No customers" description={overview.totalCustomers ? "No customer matches these filters." : "Customers appear here after the Shopify sync."} />
          ) : (
            <Table>
              <thead>
                <tr>
                  <th>Customer</th>
                  <th>Segment</th>
                  <th>Location</th>
                  <th className="r">Orders</th>
                  <th className="r">Spent</th>
                  <th className="r">Avg. order</th>
                  <th className="r">CLV estimate</th>
                  <th>Last order</th>
                  <th>Buys mostly</th>
                  <th>Email</th>
                </tr>
              </thead>
              <tbody>
                {list.rows.map((c) => (
                  <tr key={c.id}>
                    <td className="min-w-[180px]">
                      <Link href={`/customers/${c.id}`} className="font-semibold hover:underline">
                        {c.name}
                      </Link>
                      {c.email && <div className="text-[11.5px] text-mist">{c.email}</div>}
                    </td>
                    <td>
                      <Badge tone={segmentTone(c.segment)}>{c.segment ?? "Not calculated"}</Badge>
                    </td>
                    <td className="min-w-[130px] text-[12.5px]">{c.location ?? <span className="text-mist">—</span>}</td>
                    <td className="r num">{formatNumber(c.orders)}</td>
                    <td className="r num">{formatMYR(c.spent)}</td>
                    <td className="r num">{c.orders ? formatMYR(c.aov) : "—"}</td>
                    <td className="r num">{c.clv === null ? "—" : formatMYR(c.clv)}</td>
                    <td className="text-[12.5px]">{c.lastOrderAt ? formatDate(c.lastOrderAt) : <span className="text-mist">Never</span>}</td>
                    <td className="text-[12.5px]">{c.preferredCategory ?? <span className="text-mist">—</span>}</td>
                    <td>{c.subscribed ? <Badge tone="positive">Subscribed</Badge> : <span className="text-[12px] text-mist">No</span>}</td>
                  </tr>
                ))}
              </tbody>
            </Table>
          )}
          <Pagination base={base} params={params} page={list.page} pageSize={list.pageSize} total={list.total} />
        </CardBody>
      </Card>
      <p className="mt-3 text-[11.5px] text-mist">
        CLV estimate = average order value × orders per year × expected customer lifespan ({crm.expectedLifespanYears} years). It is a revenue estimate, not profit, and is shown only after a first order.
      </p>
    </>
  );
}

function chip(active: boolean) {
  return `inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-[12.5px] font-medium ${active ? "bg-ink text-white" : "bg-fog text-graphite hover:bg-line"}`;
}
