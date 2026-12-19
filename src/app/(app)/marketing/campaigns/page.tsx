import Link from "next/link";
import { Plus } from "lucide-react";
import { SearchBox, SelectFilter } from "@/components/forms/filters";
import { ExportLinks } from "@/components/export-links";
import { Badge, Card, CardBody, EmptyState, LinkButton, Table } from "@/components/ui";
import { requireUser } from "@/lib/auth/session";
import { can } from "@/lib/auth/rbac";
import { formatDate } from "@/lib/dates";
import { formatMYR, formatNumber, formatPct } from "@/lib/money";
import { readParams, type SearchParams } from "@/lib/page";
import { campaignPerformance } from "@/lib/services/analytics/marketing";
import { CAMPAIGN_STATUSES, CAMPAIGN_STATUS_LABEL, type CampaignStatus } from "@/lib/services/marketing";

export const metadata = { title: "Campaigns" };

const STATUS_TONE: Record<string, "positive" | "info" | "neutral" | "caution"> = { active: "positive", planned: "info", completed: "neutral", cancelled: "caution" };

export default async function CampaignsPage({ searchParams }: { searchParams: SearchParams }) {
  const user = await requireUser("marketing.view");
  const params = await readParams(searchParams);
  const manage = can(user.role, "marketing.manage");
  const fin = can(user.role, "dashboard.financials") || can(user.role, "reports.financial");
  const q = params.q?.trim().toLowerCase();
  const all = await campaignPerformance();
  const rows = all.filter((c) => (!params.status || c.status === params.status) && (!q || `${c.name} ${c.code}`.toLowerCase().includes(q)));
  const totals = rows.reduce((a, c) => ({ spend: a.spend + c.spend, budget: a.budget + c.budget, orders: a.orders + c.attributedOrders, net: a.net + c.attributedNetSales }), { spend: 0, budget: 0, orders: 0, net: 0 });

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <SelectFilter basePath="/marketing/campaigns" params={params} name="status" label="Status" emptyLabel="All statuses" options={CAMPAIGN_STATUSES.map((s) => ({ value: s, label: CAMPAIGN_STATUS_LABEL[s] }))} />
          <SearchBox basePath="/marketing/campaigns" params={params} placeholder="Campaign name or code" />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <ExportLinks href={`/api/marketing/campaigns/export?${params.status ? `status=${params.status}` : ""}`} />
          {manage && (
            <LinkButton href="/marketing/campaigns/new" variant="primary">
              <Plus size={15} aria-hidden /> New campaign
            </LinkButton>
          )}
        </div>
      </div>

      <Card>
        <CardBody className="p-0">
          {rows.length === 0 ? (
            <EmptyState
              title={all.length ? "No campaigns match" : "No campaigns yet"}
              description="A campaign groups its ad spend, Buffer posts and the orders that carry its UTM campaign value or discount codes."
              action={manage && !all.length ? <LinkButton href="/marketing/campaigns/new" variant="primary">New campaign</LinkButton> : undefined}
            />
          ) : (
            <Table>
              <thead>
                <tr>
                  <th>Campaign</th>
                  <th>Status</th>
                  <th className="r">Budget</th>
                  <th className="r">Spend</th>
                  <th className="r">Attributed orders</th>
                  <th className="r">Net sales</th>
                  {fin && <th className="r">Gross profit</th>}
                  <th className="r">ROAS</th>
                  <th className="r">CPA</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((c) => (
                  <tr key={c.id}>
                    <td className="min-w-[220px]">
                      <Link href={`/marketing/campaigns/${c.id}`} className="font-semibold hover:underline">
                        {c.name}
                      </Link>
                      <div className="text-[11.5px] text-mist">
                        <span className="num">{c.code}</span> · {formatDate(c.startDate)} – {c.endDate ? formatDate(c.endDate) : "open"}
                        {c.channels.length ? ` · ${c.channels.join(", ")}` : ""}
                      </div>
                      {c.attributionRule.startsWith("No UTM") && <div className="text-[11.5px] text-caution">No UTM value or discount code: sales cannot be attributed</div>}
                    </td>
                    <td>
                      <Badge tone={STATUS_TONE[c.status]}>{CAMPAIGN_STATUS_LABEL[c.status as CampaignStatus] ?? c.status}</Badge>
                    </td>
                    <td className="r num">{c.budget ? formatMYR(c.budget) : "—"}</td>
                    <td className="r num">
                      {formatMYR(c.spend)}
                      {c.budgetUtilisation !== null && <div className={c.budgetUtilisation > 1 ? "whitespace-nowrap text-[11.5px] text-negative" : "whitespace-nowrap text-[11.5px] text-mist"}>{formatPct(c.budgetUtilisation)} of budget</div>}
                    </td>
                    <td className="r num">
                      {formatNumber(c.attributedOrders)}
                      {c.newCustomers > 0 && <div className="text-[11.5px] text-mist">{c.newCustomers} new</div>}
                    </td>
                    <td className="r num">{formatMYR(c.attributedNetSales)}</td>
                    {fin && <td className="r num">{formatMYR(c.attributedGrossProfit)}</td>}
                    <td className="r num">{c.roas === null ? "—" : `${c.roas.toFixed(2)}×`}</td>
                    <td className="r num">{c.cpa === null ? "—" : formatMYR(c.cpa)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr>
                  <td colSpan={2} className="font-semibold">
                    {rows.length} campaign{rows.length === 1 ? "" : "s"}
                  </td>
                  <td className="r num font-semibold">{formatMYR(totals.budget)}</td>
                  <td className="r num font-semibold">{formatMYR(totals.spend)}</td>
                  <td className="r num font-semibold">{formatNumber(totals.orders)}</td>
                  <td className="r num font-semibold">{formatMYR(totals.net)}</td>
                  <td colSpan={fin ? 3 : 2} className="text-[11.5px] text-mist">
                    Totals can double count orders that match two campaigns.
                  </td>
                </tr>
              </tfoot>
            </Table>
          )}
        </CardBody>
      </Card>
    </div>
  );
}
