import Link from "next/link";
import { PeriodFilter } from "@/components/forms/filters";
import { ExportLinks } from "@/components/export-links";
import { Button, Card, CardBody, CardHeader, Input, Notice, Table, Tabs } from "@/components/ui";
import { requireUser } from "@/lib/auth/session";
import { cn } from "@/lib/cn";
import { formatDate, formatPeriod, localDate, parsePeriod, previousPeriod, type Period } from "@/lib/dates";
import { formatMYR } from "@/lib/money";
import { readParams, type SearchParams } from "@/lib/page";
import { STATEMENT_TITLES, statementDoc, type StatementView } from "@/lib/services/statement-docs";

export const metadata = { title: "Financial statements" };

const VIEWS: StatementView[] = ["pl", "bs", "cf", "tb"];
const isDate = (s?: string) => !!s && /^\d{4}-\d{2}-\d{2}$/.test(s);

type Row = { section: string; account: string; amount?: number | null; kind?: string; code?: string; name?: string; type?: string; debit?: number; credit?: number };

/** Journal filtered to one account over the statement's dates, so every figure can be traced to its entries. */
function drillHref(code: string, p: Period, pointInTime: boolean) {
  const qs = new URLSearchParams({ account: code, period: "custom", from: pointInTime ? "2000-01-01" : p.start, to: p.end });
  return `/accounting/journal?${qs}`;
}

export default async function StatementsPage({ searchParams }: { searchParams: SearchParams }) {
  await requireUser("accounting.view");
  const params = await readParams(searchParams);
  const view = (VIEWS.includes(params.view as StatementView) ? params.view : "pl") as StatementView;
  const pointInTime = view === "bs" || view === "tb";
  const asOf = isDate(params.asOf) ? params.asOf! : localDate();
  const period = parsePeriod(params, "mtd");
  const p: Period = pointInTime ? { start: asOf, end: asOf } : period;
  const [doc, prevDoc] = await Promise.all([statementDoc(view, p), view === "pl" ? statementDoc("pl", previousPeriod(period)) : null]);
  const sheet = doc.sheets[0];
  const rows = sheet.rows as Row[];
  const prevAmount = new Map<string, number>();
  for (const r of (prevDoc?.sheets[0].rows ?? []) as Row[]) prevAmount.set(r.kind === "total" ? r.section : `${r.section}|${r.account}`, Number(r.amount ?? 0));

  const filterParams = pointInTime ? { view, asOf } : { view, period: params.period, from: params.from, to: params.to };
  const exportQs = new URLSearchParams(Object.entries(filterParams).filter(([, v]) => v) as [string, string][]).toString();
  const keep = (v: StatementView) => {
    const qs = new URLSearchParams({ view: v });
    if (params.period) qs.set("period", params.period);
    if (params.from) qs.set("from", params.from);
    if (params.to) qs.set("to", params.to);
    if (params.asOf) qs.set("asOf", params.asOf);
    return `/accounting/statements?${qs}`;
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Tabs tabs={VIEWS.map((v) => ({ id: v, label: STATEMENT_TITLES[v], href: keep(v) }))} active={view} />
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3">
        {pointInTime ? (
          <form method="get" className="no-print flex flex-wrap items-center gap-2">
            <input type="hidden" name="view" value={view} />
            <label htmlFor="asOf" className="text-[13px] font-medium text-graphite">
              As at
            </label>
            <Input id="asOf" type="date" name="asOf" defaultValue={asOf} className="!w-auto" />
            <Button type="submit">Show</Button>
          </form>
        ) : (
          <PeriodFilter basePath="/accounting/statements" params={{ ...params, view }} preset={period.preset} start={period.start} end={period.end} />
        )}
        <ExportLinks href={`/api/accounting/statements/export?${exportQs}`} />
      </div>

      {doc.notes.slice(1).map((n) => (
        <Notice key={n} tone={n.includes("out by") || n.includes("do not agree") || n.includes("no ledger posting") ? "caution" : "info"}>
          {n}
        </Notice>
      ))}

      <Card>
        <CardHeader title={doc.title} description={pointInTime ? `As at ${formatDate(asOf)}` : formatPeriod(period)} />
        <CardBody className="p-0">
          {view === "tb" ? (
            <Table>
              <thead>
                <tr>
                  <th>Account</th>
                  <th>Type</th>
                  <th className="r">Debit</th>
                  <th className="r">Credit</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r, i) =>
                  r.code ? (
                    <tr key={i}>
                      <td>
                        <Link href={drillHref(r.code, p, true)} className="hover:underline">
                          <span className="num font-semibold">{r.code}</span> {r.name}
                        </Link>
                      </td>
                      <td className="capitalize text-graphite">{r.type}</td>
                      <td className="r num">{r.debit ? formatMYR(r.debit) : ""}</td>
                      <td className="r num">{r.credit ? formatMYR(r.credit) : ""}</td>
                    </tr>
                  ) : (
                    <tr key={i} className="font-bold">
                      <td>Total</td>
                      <td />
                      <td className="r num">{formatMYR(r.debit ?? 0)}</td>
                      <td className="r num">{formatMYR(r.credit ?? 0)}</td>
                    </tr>
                  ),
                )}
              </tbody>
            </Table>
          ) : (
            <Table>
              <thead>
                <tr>
                  <th>Line</th>
                  <th className="r">{pointInTime ? formatDate(asOf) : formatPeriod(period)}</th>
                  {prevDoc && <th className="r">{formatPeriod(previousPeriod(period))}</th>}
                </tr>
              </thead>
              <tbody>
                {rows.map((r, i) => {
                  const total = r.kind === "total";
                  const startsSection = !total && (i === 0 || rows[i - 1].section !== r.section || rows[i - 1].kind === "total");
                  const code = /^\d{4}\b/.exec(r.account)?.[0];
                  const prev = prevDoc ? (prevAmount.get(total ? r.section : `${r.section}|${r.account}`) ?? 0) : null;
                  return (
                    <FragmentRows key={i} header={startsSection ? r.section : null} cols={prevDoc ? 3 : 2}>
                      <tr className={cn(total && "bg-paper font-bold")}>
                        <td className={cn(!total && "pl-10")}>
                          {total ? (
                            <>
                              {r.section}
                              {r.account && <span className="ml-2 text-[12px] font-medium text-mist">{r.account}</span>}
                            </>
                          ) : code ? (
                            <Link href={drillHref(code, p, pointInTime)} className="hover:underline">
                              {r.account}
                            </Link>
                          ) : (
                            r.account
                          )}
                        </td>
                        <td className={cn("r num", Number(r.amount) < 0 && "text-negative")}>{formatMYR(Number(r.amount ?? 0))}</td>
                        {prev !== null && <td className={cn("r num text-graphite", prev < 0 && "text-negative")}>{formatMYR(prev)}</td>}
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
