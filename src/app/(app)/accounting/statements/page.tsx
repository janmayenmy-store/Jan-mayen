import Link from "next/link";
import { PeriodFilter, SelectFilter } from "@/components/forms/filters";
import { ExportLinks } from "@/components/export-links";
import { Button, Card, CardBody, CardHeader, Input, Notice, Table, Tabs } from "@/components/ui";
import { requireUser } from "@/lib/auth/session";
import { cn } from "@/lib/cn";
import { addDays, formatDate, formatPeriod, localDate, parsePeriod, type Period } from "@/lib/dates";
import { formatMYR } from "@/lib/money";
import { readParams, type SearchParams } from "@/lib/page";
import { financialYear } from "@/lib/services/analytics/finance";
import { COMPARE_OPTIONS, parseCompare, STATEMENT_TITLES, statementDoc, type StatementView } from "@/lib/services/statement-docs";

export const metadata = { title: "Financial statements" };

const VIEWS: StatementView[] = ["pl", "bs", "cf", "tb"];
const isDate = (s?: string) => !!s && /^\d{4}-\d{2}-\d{2}$/.test(s);

type Row = Record<string, unknown> & { section?: string; account?: string; code?: string | null; kind?: string };

/** The general ledger for one account over the statement's dates, so every figure can be traced to its entries. */
function ledgerHref(code: string, p: Period) {
  return `/accounting/ledger?${new URLSearchParams({ account: code, period: "custom", from: p.start, to: p.end })}`;
}

export default async function StatementsPage({ searchParams }: { searchParams: SearchParams }) {
  await requireUser("accounting.view");
  const params = await readParams(searchParams);
  const view = (VIEWS.includes(params.view as StatementView) ? params.view : "pl") as StatementView;
  const today = localDate();
  const thisFy = await financialYear(today);
  const lastFy = await financialYear(addDays(thisFy.start, -1));

  // Balance sheet: a date. Trial balance: a period inside one financial year (default: this year to date).
  // An older ?asOf= link to the trial balance means "from the start of that date's financial year".
  const asOf = isDate(params.asOf) ? params.asOf! : today;
  let period: Period & { preset?: string } = parsePeriod(params, "mtd");
  if (view === "tb" && !params.period) period = isDate(params.asOf) ? { start: (await financialYear(asOf)).start, end: asOf, preset: "custom" } : { ...thisFy, end: today, preset: "custom" };
  const p: Period = view === "bs" ? { start: asOf, end: asOf } : period;
  const compare = parseCompare(view, params.compare);
  const doc = await statementDoc(view, p, compare);
  const sheet = doc.sheets[0];
  const rows = sheet.rows as Row[];
  const moneyCols = sheet.columns.filter((c) => c.format === "money");
  const glPeriod = (view === "bs" ? { start: (await financialYear(asOf)).start, end: asOf } : view === "tb" ? { start: p.start, end: p.end } : p) as Period;

  const filterParams: Record<string, string | undefined> =
    view === "bs" ? { view, asOf, compare: compare !== "none" ? compare : undefined } : { view, period: params.period ?? (view === "tb" ? "custom" : undefined), from: params.period ? params.from : view === "tb" ? p.start : undefined, to: params.period ? params.to : view === "tb" ? p.end : undefined, compare: compare !== "none" ? compare : undefined };
  const exportQs = new URLSearchParams(Object.entries(filterParams).filter(([, v]) => v) as [string, string][]).toString();
  const tabHref = (v: StatementView) => {
    const qs = new URLSearchParams({ view: v });
    for (const k of ["period", "from", "to", "asOf"] as const) if (params[k]) qs.set(k, params[k]!);
    return `/accounting/statements?${qs}`;
  };
  const yearHref = (fy: Period) =>
    view === "bs"
      ? `/accounting/statements?${new URLSearchParams({ view, asOf: fy.end < today ? fy.end : today, ...(compare !== "none" ? { compare } : {}) })}`
      : `/accounting/statements?${new URLSearchParams({ view, period: "custom", from: fy.start, to: fy.end < today ? fy.end : today, ...(compare !== "none" ? { compare } : {}) })}`;

  return (
    <div className="space-y-6">
      <Tabs tabs={VIEWS.map((v) => ({ id: v, label: STATEMENT_TITLES[v], href: tabHref(v) }))} active={view} />
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          {view === "bs" ? (
            <form method="get" className="no-print flex flex-wrap items-center gap-2">
              <input type="hidden" name="view" value={view} />
              {compare !== "none" && <input type="hidden" name="compare" value={compare} />}
              <label htmlFor="asOf" className="text-[13px] font-medium text-graphite">
                As at
              </label>
              <Input id="asOf" type="date" name="asOf" defaultValue={asOf} className="!w-auto" />
              <Button type="submit">Show</Button>
            </form>
          ) : (
            <PeriodFilter basePath="/accounting/statements" params={{ ...params, view }} preset={period.preset ?? "custom"} start={period.start} end={period.end} />
          )}
          {view !== "tb" && (
            <SelectFilter
              basePath="/accounting/statements"
              params={{ ...params, view }}
              name="compare"
              label="Compare with"
              emptyLabel="No comparison"
              options={COMPARE_OPTIONS[view].filter((o) => o.id !== "none").map((o) => ({ value: o.id, label: o.label }))}
            />
          )}
        </div>
        <ExportLinks href={`/api/accounting/statements/export?${exportQs}`} />
      </div>
      <p className="no-print -mt-3 text-[12.5px] text-graphite">
        Financial year:{" "}
        <Link className="font-semibold text-ink hover:underline" href={yearHref(thisFy)}>
          this year ({formatPeriod(thisFy)})
        </Link>
        {" · "}
        <Link className="font-semibold text-ink hover:underline" href={yearHref(lastFy)}>
          last year ({formatPeriod(lastFy)})
        </Link>
      </p>

      {doc.notes.slice(1).map((n) => (
        <Notice key={n} tone={/out by|do not agree|no ledger posting|cross the end/.test(n) ? "caution" : "info"}>
          {n}
        </Notice>
      ))}

      <Card>
        <CardHeader title={doc.title} description={doc.meta.map((m) => `${m.label}: ${m.value}`).join(" · ")} />
        <CardBody className="overflow-x-auto p-0">
          {view === "tb" ? (
            <Table>
              <thead>
                <tr>
                  {sheet.columns.map((c) => (
                    <th key={c.key} className={cn(c.format === "money" && "r")}>
                      {c.label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((r, i) => (
                  <tr key={i} className={cn(r.kind === "total" && "bg-paper font-bold")}>
                    <td>
                      {r.code ? (
                        <Link href={ledgerHref(String(r.code), glPeriod)} className="hover:underline">
                          {String(r.account)}
                        </Link>
                      ) : (
                        String(r.account)
                      )}
                    </td>
                    {moneyCols.map((c) => (
                      <td key={c.key} className="r num">
                        {r[c.key] === null || r[c.key] === undefined ? "" : formatMYR(Number(r[c.key]))}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </Table>
          ) : (
            <Table>
              <thead>
                <tr>
                  <th>Line</th>
                  {moneyCols.map((c) => (
                    <th key={c.key} className="r whitespace-nowrap">
                      {moneyCols.length > 1 ? c.label : view === "bs" ? formatDate(asOf) : formatPeriod(p)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((r, i) => {
                  const total = r.kind === "total";
                  const startsSection = !total && (i === 0 || rows[i - 1].section !== r.section || rows[i - 1].kind === "total");
                  return (
                    <FragmentRows key={i} header={startsSection ? String(r.section) : null} cols={moneyCols.length + 1}>
                      <tr className={cn(total && "bg-paper font-bold")}>
                        <td className={cn(!total && "pl-10")}>
                          {total ? (
                            <>
                              {r.section}
                              {r.account && <span className="ml-2 text-[12px] font-medium text-mist">{r.account}</span>}
                            </>
                          ) : r.code ? (
                            <Link href={ledgerHref(String(r.code), glPeriod)} className="hover:underline">
                              {r.account}
                            </Link>
                          ) : (
                            r.account
                          )}
                        </td>
                        {moneyCols.map((c, j) => {
                          const v = Number(r[c.key] ?? 0);
                          return (
                            <td key={c.key} className={cn("r num", v < 0 && "text-negative", j > 0 && c.key !== "amount" && "text-graphite", c.key === "amount" && moneyCols.length > 2 && "font-semibold")}>
                              {formatMYR(v)}
                            </td>
                          );
                        })}
                      </tr>
                    </FragmentRows>
                  );
                })}
              </tbody>
            </Table>
          )}
        </CardBody>
      </Card>
      <p className="text-[12px] text-mist">{doc.notes[0]}</p>
    </div>
  );
}

function FragmentRows({ header, cols, children }: { header: string | null; cols: number; children: React.ReactNode }) {
  return (
    <>
      {header && (
        <tr>
          <td colSpan={cols} className="pt-5 text-[11.5px] font-semibold uppercase tracking-[0.06em] text-mist">
            {header}
          </td>
        </tr>
      )}
      {children}
    </>
  );
}
