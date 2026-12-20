import Link from "next/link";
import { PeriodFilter } from "@/components/forms/filters";
import { ExportLinks } from "@/components/export-links";
import { Card, CardBody, CardHeader, EmptyState, Notice, Table } from "@/components/ui";
import { requireUser } from "@/lib/auth/session";
import { cn } from "@/lib/cn";
import { addDays, formatPeriod, localDate, parsePeriod, type Period } from "@/lib/dates";
import { formatMYR } from "@/lib/money";
import { readParams, type SearchParams } from "@/lib/page";
import { financialYear } from "@/lib/services/analytics/finance";
import { changesInEquity, EQUITY_COLUMN_LABELS, EQUITY_COLUMNS, RE_STATUS_LABEL, retainedEarningsByYear } from "@/lib/services/equity-reports";

export const metadata = { title: "Changes in equity" };

const pct = (bps: number) => `${(bps / 100).toFixed(2).replace(/\.?0+$/, "")}%`;
const rm = (sen: number) => formatMYR(sen / 100);

export default async function EquityPage({ searchParams }: { searchParams: SearchParams }) {
  await requireUser("accounting.view");
  const params = await readParams(searchParams);
  const today = localDate();
  const thisFy = await financialYear(today);
  const lastFy = await financialYear(addDays(thisFy.start, -1));
  const period: Period & { preset?: string } = params.period ? parsePeriod(params, "ytd") : { ...thisFy, preset: "custom" };
  const [s, years] = await Promise.all([changesInEquity(period), retainedEarningsByYear()]);
  // Columns with nothing in them in any row are left out on screen; the export keeps all five.
  const cols = EQUITY_COLUMNS.filter((c) => s.rows.some((r) => r.amounts[c] !== 0));
  const qs = new URLSearchParams({ period: "custom", from: period.start, to: period.end }).toString();
  const yearHref = (fy: Period) => `/accounting/equity?${new URLSearchParams({ period: "custom", from: fy.start, to: fy.end })}`;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <PeriodFilter basePath="/accounting/equity" params={params} preset={period.preset ?? "custom"} start={period.start} end={period.end} />
          {[
            { label: "This financial year", fy: thisFy },
            { label: "Last financial year", fy: lastFy },
          ].map((x) => (
            <Link
              key={x.label}
              href={yearHref(x.fy)}
              className={cn("rounded-full px-3 py-1.5 text-[12.5px] font-semibold", period.start === x.fy.start && period.end === x.fy.end ? "bg-ink text-white" : "bg-fog text-graphite hover:text-ink")}
            >
              {x.label}
            </Link>
          ))}
        </div>
        <ExportLinks href={`/api/accounting/equity/export?${qs}`} />
      </div>

      {!s.reconciles && <Notice tone="negative">The movements do not add up to the closing balances. Check the trial balance.</Notice>}

      <Card>
        <CardHeader
          title="Statement of changes in equity"
          description={`${formatPeriod(period)}. Management accounts from the ERP ledger. Profit stays in retained earnings until its year is closed and allocated to the partners' current accounts.`}
        />
        <CardBody className="p-0">
          <Table>
            <thead>
              <tr>
                <th />
                {cols.map((c) => (
                  <th key={c} className="r">
                    {EQUITY_COLUMN_LABELS[c]}
                  </th>
                ))}
                <th className="r">Total</th>
              </tr>
            </thead>
            <tbody>
              {s.rows
                .filter((r) => r.kind === "total" || cols.some((c) => r.amounts[c] !== 0))
                .map((r) => (
                  <tr key={r.key} className={cn(r.kind === "total" && "font-semibold")}>
                    <td>{r.label}</td>
                    {cols.map((c) => (
                      <td key={c} className="r num">
                        {r.amounts[c] ? rm(r.amounts[c]) : <span className="text-mist">—</span>}
                      </td>
                    ))}
                    <td className="r num">{rm(r.total)}</td>
                  </tr>
                ))}
            </tbody>
          </Table>
        </CardBody>
      </Card>

      <Card>
        <CardHeader title="By partner" description="Drawings posted to 3100 are not split by partner; record them against the partner's current account to show them here." />
        <CardBody className={s.partners.length ? "p-0" : undefined}>
          {s.partners.length === 0 ? (
            <EmptyState
              title="No partners set up"
              description="Add the partners and their profit-sharing ratios to allocate profit at the year end."
              action={
                <Link href="/accounting/year-end/partners" className="text-[13px] font-semibold text-ink hover:underline">
                  Set up partners
                </Link>
              }
            />
          ) : (
            <Table>
              <thead>
                <tr>
                  <th>Partner</th>
                  <th className="r">Share</th>
                  <th className="r">Capital b/f</th>
                  <th className="r">Capital movements</th>
                  <th className="r">Capital c/f</th>
                  <th className="r">Current a/c b/f</th>
                  <th className="r">Profit allocated</th>
                  <th className="r">Drawings</th>
                  <th className="r">Other credits</th>
                  <th className="r">Current a/c c/f</th>
                </tr>
              </thead>
              <tbody>
                {s.partners.map((p) => (
                  <tr key={p.partnerId}>
                    <td className="font-semibold">
                      {p.name}
                      {!p.isActive && <span className="ml-1 text-[11.5px] font-normal text-mist">(left)</span>}
                    </td>
                    <td className="r num">{pct(p.profitShareBps)}</td>
                    <td className="r num">{rm(p.capitalOpening)}</td>
                    <td className="r num">{rm(p.capitalMovement)}</td>
                    <td className="r num">{rm(p.capitalClosing)}</td>
                    <td className="r num">{rm(p.currentOpening)}</td>
                    <td className="r num">{rm(p.allocated)}</td>
                    <td className="r num">{rm(p.drawings)}</td>
                    <td className="r num">{rm(p.currentOther)}</td>
                    <td className="r num font-semibold">{rm(p.currentClosing)}</td>
                  </tr>
                ))}
              </tbody>
            </Table>
          )}
        </CardBody>
      </Card>

      <Card>
        <CardHeader title="Retained earnings by financial year" actions={<ExportLinks href="/api/accounting/equity/export?report=retained" />} />
        <CardBody className={years.length ? "p-0" : undefined}>
          {years.length === 0 ? (
            <EmptyState title="No entries yet" description="Financial years appear once entries are posted." />
          ) : (
            <Table>
              <thead>
                <tr>
                  <th>Financial year</th>
                  <th className="r">Brought forward</th>
                  <th className="r">Profit (loss)</th>
                  <th className="r">Adjustments</th>
                  <th className="r">Allocated to partners</th>
                  <th className="r">Carried forward</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {years
                  .slice()
                  .reverse()
                  .map((y) => (
                    <tr key={y.year.end}>
                      <td>
                        <Link href={`/accounting/year-end?year=${y.year.end}`} className="hover:underline">
                          {formatPeriod(y.year)}
                        </Link>
                      </td>
                      <td className="r num">{rm(y.broughtForward)}</td>
                      <td className="r num">{rm(y.profit)}</td>
                      <td className="r num">{y.adjustments ? rm(y.adjustments) : <span className="text-mist">—</span>}</td>
                      <td className="r num">{y.allocated ? rm(y.allocated) : <span className="text-mist">—</span>}</td>
                      <td className="r num font-semibold">{rm(y.carriedForward)}</td>
                      <td>{RE_STATUS_LABEL[y.status]}</td>
                    </tr>
                  ))}
              </tbody>
            </Table>
          )}
        </CardBody>
      </Card>
    </div>
  );
}
