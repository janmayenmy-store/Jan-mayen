import Link from "next/link";
import { Plus } from "lucide-react";
import { BarList, KpiCard } from "@/components/charts/kpi";
import { PeriodFilter } from "@/components/forms/filters";
import { Badge, Card, CardBody, CardHeader, EmptyState, LinkButton, Notice, Table } from "@/components/ui";
import { requireUser } from "@/lib/auth/session";
import { can } from "@/lib/auth/rbac";
import { formatDate, formatPeriod, parsePeriod, previousPeriod } from "@/lib/dates";
import { formatMYR, formatNumber, formatPct } from "@/lib/money";
import { readParams, type SearchParams } from "@/lib/page";
import { campaignPerformance, marketingSpend, socialReferredSales } from "@/lib/services/analytics/marketing";
import { salesSummary } from "@/lib/services/analytics/sales";
import { CAMPAIGN_STATUS_LABEL, marketingSpendByAccount, periodAttribution, type CampaignStatus } from "@/lib/services/marketing";

export const metadata = { title: "Marketing" };

const STATUS_TONE: Record<string, "positive" | "info" | "neutral" | "caution"> = { active: "positive", planned: "info", completed: "neutral", cancelled: "caution" };
const ratio = (a: number, b: number) => (b > 0 ? a / b : null);

export default async function MarketingPage({ searchParams }: { searchParams: SearchParams }) {
  const user = await requireUser("marketing.view");
  const params = await readParams(searchParams);
  const period = parsePeriod(params, "30d");
  const prev = previousPeriod(period);
  const [spend, spendPrev, att, attPrev, sales, salesPrev, byAccount, campaigns, social] = await Promise.all([
    marketingSpend(period),
    marketingSpend(prev),
    periodAttribution(period),
    periodAttribution(prev),
    salesSummary(period),
    salesSummary(prev),
    marketingSpendByAccount(period),
    campaignPerformance({ activeBetween: period }),
    socialReferredSales(period),
  ]);
  const manage = can(user.role, "marketing.manage");
  const canExpense = can(user.role, "accounting.manage");
  const canLedger = can(user.role, "accounting.view");
  const compareLabel = `vs ${formatPeriod(prev)}`;
  const attRoas = ratio(att.attributedNet, spend.campaignLinkedSpend);
  const attRoasPrev = ratio(attPrev.attributedNet, spendPrev.campaignLinkedSpend);
  const mer = ratio(sales.netSales, spend.ledgerSpend);
  const merPrev = ratio(salesPrev.netSales, spendPrev.ledgerSpend);
  const cac = sales.newCustomers > 0 && spend.ledgerSpend > 0 ? spend.ledgerSpend / sales.newCustomers : null;
  const cacPrev = salesPrev.newCustomers > 0 && spendPrev.ledgerSpend > 0 ? spendPrev.ledgerSpend / salesPrev.newCustomers : null;
  const totalAccount = byAccount.reduce((a, b) => a + b.amount, 0);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <PeriodFilter basePath="/marketing" params={params} preset={period.preset} start={period.start} end={period.end} />
        {manage && (
          <LinkButton href="/marketing/campaigns/new" variant="primary">
            <Plus size={15} aria-hidden /> New campaign
          </LinkButton>
        )}
      </div>

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-5">
        <KpiCard
          label="Marketing spend"
          value={formatMYR(spend.ledgerSpend)}
          current={spend.ledgerSpend}
          previous={spendPrev.ledgerSpend}
          upIsGood={false}
          compareLabel={compareLabel}
          hint={`Ledger marketing accounts · ${formatMYR(spend.campaignLinkedSpend)} linked to campaigns`}
        />
        <KpiCard
          label="Attributed net sales"
          value={formatMYR(att.attributedNet)}
          current={att.attributedNet}
          previous={attPrev.attributedNet}
          compareLabel={compareLabel}
          hint={`${formatNumber(att.attributedOrders)} order${att.attributedOrders === 1 ? "" : "s"} with a campaign's UTM or discount code`}
        />
        <KpiCard
          label="Attributed ROAS"
          value={attRoas === null ? "—" : `${attRoas.toFixed(2)}×`}
          current={attRoas}
          previous={attRoasPrev}
          compareLabel={compareLabel}
          hint={spend.campaignLinkedSpend > 0 ? "Attributed net sales ÷ campaign-linked spend" : "No campaign-linked spend in the period"}
        />
        <KpiCard
          label="Cost per new customer"
          value={cac === null ? "—" : formatMYR(cac)}
          current={cac}
          previous={cacPrev}
          upIsGood={false}
          compareLabel={compareLabel}
          hint={`Marketing spend ÷ ${formatNumber(sales.newCustomers)} new customer${sales.newCustomers === 1 ? "" : "s"} (all sources)`}
        />
        <KpiCard
          label="Sales per RM 1 of marketing"
          value={mer === null ? "—" : `RM ${mer.toFixed(2)}`}
          current={mer}
          previous={merPrev}
          compareLabel={compareLabel}
          hint="All net sales ÷ marketing spend. A ratio, not attribution"
        />
      </div>

      {spend.ledgerSpend === 0 && (
        <Notice tone="caution" title="No marketing spend recorded for this period">
          ROAS and cost per customer need spend.{" "}
          {canExpense ? (
            <>
              Record ad invoices and other marketing costs in{" "}
              <Link href="/accounting/expenses/new" className="font-semibold underline">
                Accounting → Expenses
              </Link>{" "}
              under a marketing category, and link each one to its campaign.
            </>
          ) : (
            "The accountant records ad invoices and other marketing costs in Accounting → Expenses, linked to their campaign."
          )}
        </Notice>
      )}

      <div className="grid gap-6 xl:grid-cols-3">
        <Card>
          <CardHeader title="Where the period's orders came from" description={`${formatNumber(att.orders)} orders · ${formatMYR(att.net)} net sales`} actions={<Link href={`/marketing/attribution?${new URLSearchParams(Object.entries({ period: params.period, from: params.from, to: params.to }).filter(([, v]) => v) as [string, string][])}`} className="text-[12px] font-medium text-graphite hover:text-ink">Details →</Link>} />
          <CardBody>
            <BarList
              format={formatMYR}
              items={[
                { label: "Attributed to a campaign", value: att.attributedNet, sub: `${formatNumber(att.attributedOrders)} orders · UTM campaign or discount code of a campaign` },
                { label: "Tagged, no campaign", value: att.taggedNet, sub: `${formatNumber(att.taggedOrders)} orders · has UTM or a code not set up on a campaign` },
                { label: "No UTM or discount code", value: att.untrackedNet, sub: `${formatNumber(att.untrackedOrders)} orders · direct, organic or untagged links` },
              ]}
            />
            <p className="mt-4 text-[11.5px] text-mist">An order can match more than one campaign; here it is counted once.</p>
          </CardBody>
        </Card>
        <Card>
          <CardHeader title="Marketing spend by account" description={`${formatPeriod(period)} · from the ledger`} actions={canExpense ? <Link href="/accounting/expenses/new" className="text-[12px] font-medium text-graphite hover:text-ink">Record expense →</Link> : undefined} />
          <CardBody>
            <BarList
              format={formatMYR}
              emptyText="No marketing spend posted in this period."
              items={byAccount.map((a) => ({ label: a.name, value: a.amount, sub: `${a.code} · ${totalAccount ? formatPct(a.amount / totalAccount) : ""}`, href: canLedger ? `/accounting/journal?account=${a.code}&period=custom&from=${period.start}&to=${period.end}` : undefined }))}
            />
          </CardBody>
        </Card>
        <Card>
          <CardHeader title="Orders from social links" description="UTM source or referrer names a social network" />
          <CardBody>
            <BarList
              format={formatMYR}
              emptyText="No orders in this period came through a tagged social link."
              items={social.map((s) => ({ label: s.source, value: s.sales, sub: `${formatNumber(s.orders)} order${s.orders === 1 ? "" : "s"} · sales after discounts` }))}
            />
            <p className="mt-4 text-[11.5px] text-mist">Shows where buyers arrived from, not that a post caused the sale. Engagement figures are on the Social Media Analytics page.</p>
          </CardBody>
        </Card>
      </div>

      <Card>
        <CardHeader title="Campaigns running in this period" description="Lifetime figures for each campaign (its dates plus 7 days for late orders)" actions={<Link href="/marketing/campaigns" className="text-[12px] font-medium text-graphite hover:text-ink">All campaigns →</Link>} />
        <CardBody className="p-0">
          {campaigns.length === 0 ? (
            <EmptyState
              title="No campaigns in this period"
              description="Create a campaign with its UTM campaign value and discount codes so its orders can be attributed. Link its ad spend from Accounting → Expenses."
              action={manage ? <LinkButton href="/marketing/campaigns/new" variant="primary">New campaign</LinkButton> : undefined}
            />
          ) : (
            <Table>
              <thead>
                <tr>
                  <th>Campaign</th>
                  <th>Status</th>
                  <th className="r">Spend</th>
                  <th className="r">Orders</th>
                  <th className="r">Net sales</th>
                  <th className="r">ROAS</th>
                  <th className="r">CPA</th>
                  <th className="r">Engagements</th>
                </tr>
              </thead>
              <tbody>
                {campaigns.map((c) => (
                  <tr key={c.id}>
                    <td className="min-w-[220px]">
                      <Link href={`/marketing/campaigns/${c.id}`} className="font-semibold hover:underline">
                        {c.name}
                      </Link>
                      <div className="text-[11.5px] text-mist">
                        <span className="num">{c.code}</span> · {formatDate(c.startDate)} – {c.endDate ? formatDate(c.endDate) : "open"}
                      </div>
                    </td>
                    <td>
                      <Badge tone={STATUS_TONE[c.status]}>{CAMPAIGN_STATUS_LABEL[c.status as CampaignStatus] ?? c.status}</Badge>
                    </td>
                    <td className="r num">
                      {formatMYR(c.spend)}
                      {c.budgetUtilisation !== null && <div className="whitespace-nowrap text-[11.5px] text-mist">{formatPct(c.budgetUtilisation)} of budget</div>}
                    </td>
                    <td className="r num">{formatNumber(c.attributedOrders)}</td>
                    <td className="r num">{formatMYR(c.attributedNetSales)}</td>
                    <td className="r num">{c.roas === null ? "—" : `${c.roas.toFixed(2)}×`}</td>
                    <td className="r num">{c.cpa === null ? "—" : formatMYR(c.cpa)}</td>
                    <td className="r num">
                      {formatNumber(c.engagements)}
                      <div className="text-[11.5px] text-mist">{c.posts} post{c.posts === 1 ? "" : "s"}</div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </Table>
          )}
        </CardBody>
      </Card>

      <Card>
        <CardHeader title="How these figures are worked out" />
        <CardBody className="grid gap-x-8 gap-y-2 text-[12.5px] text-graphite md:grid-cols-2">
          <p>
            <span className="font-semibold text-ink">Spend</span> is what the ledger holds in the marketing accounts for the period. Campaign spend is the posted expenses linked to a campaign, including tax that cannot be reclaimed.
          </p>
          <p>
            <span className="font-semibold text-ink">Attributed sales</span> come from Shopify orders whose last-visit <span className="font-mono">utm_campaign</span> matches a campaign, or that used one of its discount codes, between the start date and 7 days after the end date.
          </p>
          <p>
            <span className="font-semibold text-ink">Net sales</span> = gross sales − discounts − returns refunded on those orders, excluding tax and shipping.
          </p>
          <p>
            <span className="font-semibold text-ink">Not counted as sales:</span> reach, views, clicks, engagement and sessions. Orders without a UTM value or code are never assigned to a campaign by guesswork.
          </p>
        </CardBody>
      </Card>
    </div>
  );
}
