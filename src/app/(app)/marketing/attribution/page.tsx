import { PeriodFilter, SelectFilter } from "@/components/forms/filters";
import { ExportLinks } from "@/components/export-links";
import { Badge, Card, CardBody, CardHeader, EmptyState, Table } from "@/components/ui";
import { requireUser } from "@/lib/auth/session";
import { formatPeriod, parsePeriod } from "@/lib/dates";
import { formatMYR, formatNumber, formatPct } from "@/lib/money";
import { readParams, type SearchParams } from "@/lib/page";
import { discountCodeUsage, salesBySource, utmCampaignUsage } from "@/lib/services/marketing";

export const metadata = { title: "Sources & codes" };

export default async function AttributionPage({ searchParams }: { searchParams: SearchParams }) {
  await requireUser("marketing.view");
  const params = await readParams(searchParams);
  const period = parsePeriod(params, "30d");
  const touch = params.touch === "first" ? "first" : "last";
  const [sources, codes, utms] = await Promise.all([salesBySource(period, touch), discountCodeUsage(period), utmCampaignUsage(period)]);
  const qs = new URLSearchParams(Object.entries({ period: params.period, from: params.from, to: params.to }).filter(([, v]) => v) as [string, string][]);
  const exp = (view: string) => `/api/marketing/attribution/export?${new URLSearchParams([...qs, ["view", view], ["touch", touch]])}`;
  const totalNet = sources.reduce((a, s) => a + s.net, 0);
  const unlinkedCodes = codes.filter((c) => !c.campaigns).length;
  const unlinkedUtms = utms.filter((u) => !u.campaigns).length;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-2">
        <PeriodFilter basePath="/marketing/attribution" params={params} preset={period.preset} start={period.start} end={period.end} />
        <SelectFilter
          basePath="/marketing/attribution"
          params={params}
          name="touch"
          label="Visit"
          emptyLabel="Last visit"
          options={[{ value: "first", label: "First visit" }]}
        />
      </div>

      <Card>
        <CardHeader
          title={`Sales by ${touch === "first" ? "first-visit" : "last-visit"} source`}
          description={`${formatPeriod(period)} · from the UTM parameters (or referrer) Shopify recorded on each order`}
          actions={<ExportLinks href={exp("source")} />}
        />
        <CardBody className="p-0">
          {sources.length === 0 ? (
            <EmptyState title="No orders in this period" />
          ) : (
            <Table>
              <thead>
                <tr>
                  <th>Source</th>
                  <th>Medium</th>
                  <th className="r">Orders</th>
                  <th className="r">Discounts</th>
                  <th className="r">Net sales</th>
                  <th className="r">Share</th>
                </tr>
              </thead>
              <tbody>
                {sources.map((s) => (
                  <tr key={`${s.source}|${s.medium ?? ""}`}>
                    <td className={s.source.startsWith("(") ? "text-graphite" : "font-medium"}>{s.source}</td>
                    <td className="text-[12.5px] text-graphite">{s.medium ?? "—"}</td>
                    <td className="r num">{formatNumber(s.orders)}</td>
                    <td className="r num">{formatMYR(s.discounts)}</td>
                    <td className="r num">{formatMYR(s.net)}</td>
                    <td className="r num">{totalNet ? formatPct(s.net / totalNet) : "—"}</td>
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
            title="Discount codes used"
            description={unlinkedCodes ? `${unlinkedCodes} code${unlinkedCodes === 1 ? " is" : "s are"} not on any campaign, so their orders are not attributed` : "Orders per code; codes on a campaign count towards it"}
            actions={<CompactExports href={exp("codes")} />}
          />
          <CardBody className="p-0">
            {codes.length === 0 ? (
              <EmptyState title="No discount codes used in this period" />
            ) : (
              <Table>
                <thead>
                  <tr>
                    <th>Code</th>
                    <th className="r">Orders</th>
                    <th className="r">Discounts</th>
                    <th className="r">Net sales</th>
                    <th>Campaign</th>
                  </tr>
                </thead>
                <tbody>
                  {codes.map((c) => (
                    <tr key={c.code}>
                      <td className="whitespace-nowrap font-mono text-[12.5px]">
                        {c.code}
                        {c.combined && <div className="font-sans text-[11px] text-mist">sometimes combined with another code</div>}
                      </td>
                      <td className="r num">{formatNumber(c.orders)}</td>
                      <td className="r num">{formatMYR(c.discounts)}</td>
                      <td className="r num">{formatMYR(c.net)}</td>
                      <td className="text-[12px]">{c.campaigns ?? <Badge tone="caution">No campaign</Badge>}</td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            )}
          </CardBody>
        </Card>

        <Card>
          <CardHeader
            title="UTM campaign values on orders"
            description={unlinkedUtms ? `${unlinkedUtms} value${unlinkedUtms === 1 ? " has" : "s have"} no matching campaign; check for typos or create the campaign` : "Values matched to a campaign count towards it"}
            actions={<CompactExports href={exp("utm")} />}
          />
          <CardBody className="p-0">
            {utms.length === 0 ? (
              <EmptyState title="No orders carried a UTM campaign value" description="Add utm_campaign to the links in your posts, ads and emails so their orders can be attributed." />
            ) : (
              <Table>
                <thead>
                  <tr>
                    <th>utm_campaign</th>
                    <th className="r">Orders</th>
                    <th className="r">Net sales</th>
                    <th>Campaign</th>
                  </tr>
                </thead>
                <tbody>
                  {utms.map((u) => (
                    <tr key={u.utm}>
                      <td className="whitespace-nowrap font-mono text-[12.5px]">{u.utm}</td>
                      <td className="r num">{formatNumber(u.orders)}</td>
                      <td className="r num">{formatMYR(u.net)}</td>
                      <td className="text-[12px]">{u.campaigns ?? <Badge tone="caution">No campaign</Badge>}</td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            )}
          </CardBody>
        </Card>
      </div>

      <p className="text-[11.5px] text-mist">
        Net sales = gross sales − discounts − returns refunded on these orders, excluding tax and shipping. Source and code tell you where an order came from; they do not prove a channel caused it. A
        discount on an order that used two codes appears under both.
      </p>
    </div>
  );
}

/** Small text download links for the narrow cards. */
function CompactExports({ href }: { href: string }) {
  return (
    <span className="inline-flex gap-3 whitespace-nowrap text-[12px]">
      {(["csv", "xlsx", "pdf"] as const).map((f) => (
        <a key={f} href={`${href}&format=${f}`} className="font-medium text-graphite hover:text-ink" download>
          {f === "xlsx" ? "Excel" : f.toUpperCase()}
        </a>
      ))}
    </span>
  );
}
