import Link from "next/link";
import { ColumnChart } from "@/components/charts/charts";
import { KpiCard } from "@/components/charts/kpi";
import { PeriodFilter } from "@/components/forms/filters";
import { Badge, Card, CardBody, CardHeader, EmptyState, Table, hrefWith } from "@/components/ui";
import { requireUser } from "@/lib/auth/session";
import { can } from "@/lib/auth/rbac";
import { formatDate, formatPeriod, parsePeriod } from "@/lib/dates";
import { formatMYR, formatNumber, formatPct } from "@/lib/money";
import { readParams, type SearchParams } from "@/lib/page";
import { getSettings } from "@/lib/settings";
import { inventoryTurnover, inventoryValuation, stockAgeing, stockMovers, type MoverRow } from "@/lib/services/analytics/inventory";

export const metadata = { title: "Inventory analysis" };

type Klass = MoverRow["classification"];
const CLASSES: { key: Klass; label: string; tone: "positive" | "info" | "caution" | "negative" | "neutral" }[] = [
  { key: "fast", label: "Fast", tone: "positive" },
  { key: "steady", label: "Steady", tone: "info" },
  { key: "slow", label: "Slow", tone: "caution" },
  { key: "dead", label: "Dead stock", tone: "negative" },
  { key: "no stock", label: "No stock", tone: "neutral" },
];
const ROW_LIMIT = 200;

export default async function InventoryAnalysisPage({ searchParams }: { searchParams: SearchParams }) {
  const user = await requireUser("inventory.view");
  const params = await readParams(searchParams);
  const period = parsePeriod(params, "30d");
  const valuation = can(user.role, "inventory.valuation");
  const klass = CLASSES.find((c) => c.key === params.class)?.key;
  const none = Promise.resolve(null);

  const [movers, ageing, settings, value, turnover] = await Promise.all([
    stockMovers(period),
    stockAgeing(),
    getSettings("inventory"),
    valuation ? inventoryValuation() : none,
    valuation ? inventoryTurnover(period) : none,
  ]);

  const counts = Object.fromEntries(CLASSES.map((c) => [c.key, movers.filter((m) => m.classification === c.key)])) as Record<Klass, MoverRow[]>;
  const sum = (rows: MoverRow[], k: "onHand" | "unitsSold") => rows.reduce((a, r) => a + r[k], 0);
  const sumValue = (rows: MoverRow[]) => rows.reduce((a, r) => a + (r.value ?? 0), 0);
  const unitsSold = sum(movers, "unitsSold");
  const shown = klass ? counts[klass] : movers;
  const ageingUnits = ageing.reduce((a, b) => a + b.units, 0);
  const base = "/inventory/analysis";

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <PeriodFilter basePath={base} params={params} preset={period.preset} start={period.start} end={period.end} />
        <p className="text-[12.5px] text-mist">
          Sales from Shopify orders in {formatPeriod(period)} (cancelled and excluded orders left out). Stock as of now.
        </p>
      </div>

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <KpiCard label="Units sold" value={formatNumber(unitsSold)} hint={`${formatNumber(movers.filter((m) => m.unitsSold > 0).length)} variants sold at least once`} />
        <KpiCard
          label="Dead stock"
          value={`${formatNumber(sum(counts.dead, "onHand"))} units`}
          hint={valuation ? `${formatMYR(sumValue(counts.dead))} at cost · no sale in ${settings.deadStockDays} days` : `No sale in ${settings.deadStockDays} days`}
          href={hrefWith(base, params, { class: "dead" })}
        />
        <KpiCard
          label="Slow movers"
          value={`${formatNumber(counts.slow.length)} variants`}
          hint={`Sell-through under ${formatPct(settings.slowMovingSellThrough)} in the period`}
          href={hrefWith(base, params, { class: "slow" })}
        />
        {turnover ? (
          <KpiCard
            label="Inventory turnover"
            value={turnover.turnover === null ? "—" : `${turnover.turnover.toFixed(2)}×`}
            hint={
              turnover.turnover === null
                ? "Needs inventory and cost of sales in the ledger for this period"
                : `Cost of sales ${formatMYR(turnover.cogs)} ÷ average inventory ${formatMYR((turnover.openingValue + turnover.closingValue) / 2)}${turnover.daysInventoryOutstanding ? ` · ${turnover.daysInventoryOutstanding} days on hand` : ""}`
            }
          />
        ) : (
          <KpiCard label="Out of stock" value={`${formatNumber(counts["no stock"].length)} variants`} href={hrefWith(base, params, { class: "no stock" })} />
        )}
      </div>

      <div className="grid gap-6 xl:grid-cols-[1.1fr_1fr]">
        <Card>
          <CardHeader
            title="Stock age"
            description="Units still on hand by how long ago they were received (oldest stock first out). Only stock with a receipt record — opening stock, goods receipts and restocked returns — is aged."
          />
          <CardBody>
            {ageingUnits === 0 ? (
              <EmptyState title="No aged stock yet" description="Post opening inventory or a goods receipt to start ageing stock." />
            ) : (
              <>
                <ColumnChart data={ageing.map((a) => ({ label: a.label, value: a.units }))} label="Units" highlight={false} />
                <Table className="mt-4">
                  <thead>
                    <tr>
                      <th>Age</th>
                      <th className="r">Units</th>
                      <th className="r">Share</th>
                      {valuation && <th className="r">Value at cost</th>}
                    </tr>
                  </thead>
                  <tbody>
                    {ageing.map((a) => (
                      <tr key={a.label}>
                        <td>{a.label}</td>
                        <td className="r num">{formatNumber(a.units)}</td>
                        <td className="r num">{formatPct(a.units / ageingUnits)}</td>
                        {valuation && <td className="r num">{formatMYR(a.value)}</td>}
                      </tr>
                    ))}
                  </tbody>
                </Table>
              </>
            )}
          </CardBody>
        </Card>

        {value ? (
          <Card>
            <CardHeader title="Valuation by location" description="On-hand units at ERP weighted-average landed cost, or Shopify's unit cost where the ERP has none." />
            <CardBody className="p-0">
              <Table>
                <thead>
                  <tr>
                    <th>Location</th>
                    <th className="r">On hand</th>
                    <th className="r">At cost</th>
                    <th className="r">At retail</th>
                  </tr>
                </thead>
                <tbody>
                  {value.warehouses.map((w) => (
                    <tr key={w.id}>
                      <td>
                        <div className="font-medium">{w.name}</div>
                        {w.unitsWithoutCost > 0 && <div className="text-[11.5px] text-caution">{formatNumber(w.unitsWithoutCost)} units have no cost — not valued</div>}
                      </td>
                      <td className="r num">{formatNumber(w.onHand)}</td>
                      <td className="r num">{formatMYR(w.value)}</td>
                      <td className="r num">{formatMYR(w.retailValue)}</td>
                    </tr>
                  ))}
                  <tr className="font-semibold">
                    <td>Total</td>
                    <td className="r num">{formatNumber(value.onHand)}</td>
                    <td className="r num">{formatMYR(value.value)}</td>
                    <td className="r num">{formatMYR(value.retailValue)}</td>
                  </tr>
                </tbody>
              </Table>
              <p className="px-5 py-3 text-[11.5px] text-mist">
                Management view from stock records. The balance sheet uses the ledger&apos;s inventory account (1200), which can differ until stock and costs are fully posted.
              </p>
            </CardBody>
          </Card>
        ) : (
          <Card>
            <CardHeader title="Valuation" />
            <CardBody>
              <p className="text-[13px] text-graphite">Stock values are visible to roles with the inventory valuation permission.</p>
            </CardBody>
          </Card>
        )}
      </div>

      <Card>
        <CardHeader
          title="Movers"
          description={`Sell-through = units sold ÷ (sold + on hand). Fast ≥ 50%; slow < ${formatPct(settings.slowMovingSellThrough)}; dead = on hand with no sale in ${settings.deadStockDays} days (new variants excepted). Days of cover = on hand ÷ the period's daily sales rate.`}
        />
        <div className="flex flex-wrap gap-2 px-5 pb-3">
          <Link href={hrefWith(base, params, { class: null })} className={chip(!klass)}>
            All <span className="num text-mist">{formatNumber(movers.length)}</span>
          </Link>
          {CLASSES.map((c) => (
            <Link key={c.key} href={hrefWith(base, params, { class: c.key })} className={chip(klass === c.key)}>
              {c.label} <span className="num text-mist">{formatNumber(counts[c.key].length)}</span>
            </Link>
          ))}
        </div>
        <CardBody className="p-0">
          {shown.length === 0 ? (
            <EmptyState title="Nothing in this group" description="Try another period or group." />
          ) : (
            <Table>
              <thead>
                <tr>
                  <th>Product</th>
                  <th>Colour</th>
                  <th>Size</th>
                  <th className="r">On hand</th>
                  <th className="r">Sold</th>
                  <th className="r">Sell-through</th>
                  <th className="r">Days of cover</th>
                  <th>Last sold</th>
                  {valuation && <th className="r">Value</th>}
                  <th>Class</th>
                </tr>
              </thead>
              <tbody>
                {shown.slice(0, ROW_LIMIT).map((m) => {
                  const c = CLASSES.find((x) => x.key === m.classification)!;
                  return (
                    <tr key={m.variantId}>
                      <td>
                        <Link href={`/products/${m.productId}`} className="font-medium hover:underline">
                          {m.product}
                        </Link>
                        <div className="text-[11.5px] text-mist">{m.sku ?? m.variant}</div>
                      </td>
                      <td>{m.color ?? "—"}</td>
                      <td>{m.size ?? "—"}</td>
                      <td className="r num">
                        <Link href={`/inventory/movements?variant=${m.variantId}`} className="hover:underline" title="Stock movements">
                          {formatNumber(m.onHand)}
                        </Link>
                      </td>
                      <td className="r num">{formatNumber(m.unitsSold)}</td>
                      <td className="r num">{m.sellThrough === null ? "—" : formatPct(m.sellThrough)}</td>
                      <td className={`r num ${m.daysOfCover !== null && m.daysOfCover <= settings.defaultLeadTimeDays ? "text-negative" : ""}`}>
                        {m.daysOfCover === null ? "—" : formatNumber(m.daysOfCover)}
                      </td>
                      <td className="text-[12.5px]">{m.lastSoldAt ? formatDate(m.lastSoldAt) : "Never"}</td>
                      {valuation && <td className="r num">{m.value === null ? "—" : formatMYR(m.value)}</td>}
                      <td>
                        <Badge tone={c.tone}>{c.label}</Badge>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </Table>
          )}
          {shown.length > ROW_LIMIT && (
            <p className="px-5 py-3 text-[12px] text-mist">
              Showing the top {ROW_LIMIT} of {formatNumber(shown.length)} by units sold. Use Reports for the full list.
            </p>
          )}
          <p className="px-5 py-3 text-[11.5px] text-mist">Days of cover in red are at or below the default supplier lead time ({settings.defaultLeadTimeDays} days).</p>
        </CardBody>
      </Card>
    </div>
  );
}

function chip(active: boolean) {
  return `inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-[12.5px] font-medium ${active ? "bg-ink text-white" : "bg-fog text-graphite hover:bg-line"}`;
}
