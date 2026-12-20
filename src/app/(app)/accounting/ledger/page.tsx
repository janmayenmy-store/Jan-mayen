import Link from "next/link";
import { PeriodFilter, SelectFilter } from "@/components/forms/filters";
import { ExportLinks } from "@/components/export-links";
import { Badge, Card, CardBody, CardHeader, EmptyState, Notice, Stat, Table } from "@/components/ui";
import { requireUser } from "@/lib/auth/session";
import { cn } from "@/lib/cn";
import { formatDate, formatPeriod, localDate, parsePeriod, type Period } from "@/lib/dates";
import { formatMYR } from "@/lib/money";
import { readParams, type SearchParams } from "@/lib/page";
import { accountOptions } from "@/lib/services/accounting-queries";
import { financialYear } from "@/lib/services/analytics/finance";
import { generalLedger } from "@/lib/services/general-ledger";

export const metadata = { title: "General ledger" };

const PAGE_LINES = 1000;
const rm = (sen: number) => formatMYR(sen / 100);
/** Debit balances show as "Dr", credit balances as "Cr", so the sign never has to be read. */
const drcr = (sen: number) => (sen === 0 ? formatMYR(0) : `${formatMYR(Math.abs(sen) / 100)} ${sen > 0 ? "Dr" : "Cr"}`);

export default async function LedgerPage({ searchParams }: { searchParams: SearchParams }) {
  await requireUser("accounting.view");
  const params = await readParams(searchParams);
  const today = localDate();
  const fy = await financialYear(today);
  const period: Period & { preset: string } = params.period ? parsePeriod(params, "mtd") : { start: fy.start, end: today, preset: "custom" };
  const [accounts, gl] = await Promise.all([
    accountOptions(),
    generalLedger({ from: period.start, to: period.end, account: params.account || undefined, maxLinesPerAccount: params.account ? PAGE_LINES : 0 }),
  ]);
  const filterParams = { ...params, period: params.period ?? "custom", from: params.period ? params.from : period.start, to: params.period ? params.to : period.end };
  const qs = new URLSearchParams(Object.entries({ account: params.account, period: filterParams.period, from: filterParams.from, to: filterParams.to }).filter(([, v]) => v) as [string, string][]).toString();
  const acc = params.account ? gl.accounts[0] : null;
  const accountHref = (code: string) => `/accounting/ledger?${new URLSearchParams({ ...(qs ? Object.fromEntries(new URLSearchParams(qs)) : {}), account: code })}`;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <PeriodFilter basePath="/accounting/ledger" params={filterParams} preset={period.preset} start={period.start} end={period.end} />
          <SelectFilter basePath="/accounting/ledger" params={filterParams} name="account" label="Account" emptyLabel="All accounts" options={accounts.map((a) => ({ value: a.value, label: a.label }))} />
        </div>
        <ExportLinks href={`/api/accounting/ledger/export?${qs}`} label={acc ? "Export account" : "Export ledger"} />
      </div>

      {gl.yearStarts.length > 0 && (
        <Notice tone="info">
          The dates cross into a new financial year on {gl.yearStarts.map((d) => formatDate(d)).join(", ")}. Income and expense accounts restart at zero there, and 3200 Retained Earnings
          receives the finished year&apos;s profit. Those lines are marked “Carried forward”; they are not posted entries.
        </Notice>
      )}

      {acc ? (
        <>
          <Card>
            <CardHeader title={`${acc.code} ${acc.name}`} description={`${formatPeriod(period)} · ${acc.type}`} />
            <CardBody className="grid grid-cols-2 gap-6 md:grid-cols-4">
              <Stat label="Opening balance" value={drcr(acc.openingSen)} sub={formatDate(period.start)} />
              <Stat label="Debits" value={rm(acc.debitSen)} />
              <Stat label="Credits" value={rm(acc.creditSen)} sub={acc.carriedSen ? `Carried forward ${drcr(acc.carriedSen)}` : undefined} />
              <Stat label="Closing balance" value={drcr(acc.closingSen)} sub={formatDate(period.end)} />
            </CardBody>
          </Card>
          {acc.omitted > 0 && (
            <Notice tone="caution">
              Showing the first {PAGE_LINES.toLocaleString("en-MY")} lines. {acc.omitted.toLocaleString("en-MY")} more are in the totals and in the Excel export.
            </Notice>
          )}
          <Card>
            <CardBody className="overflow-x-auto p-0">
              {acc.lines.length === 0 ? (
                <EmptyState title="No entries in this period" description="The opening balance is carried to the closing balance unchanged." />
              ) : (
                <Table>
                  <thead>
                    <tr>
                      <th>Date</th>
                      <th>Entry</th>
                      <th>Description</th>
                      <th>Source</th>
                      <th className="r">Debit</th>
                      <th className="r">Credit</th>
                      <th className="r">Balance</th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr className="bg-paper">
                      <td className="whitespace-nowrap">{formatDate(period.start)}</td>
                      <td />
                      <td className="font-semibold">Opening balance</td>
                      <td />
                      <td />
                      <td />
                      <td className="r num whitespace-nowrap font-semibold">{drcr(acc.openingSen)}</td>
                    </tr>
                    {acc.lines.map((l, i) => (
                      <tr key={i} className={cn(l.carried && "text-graphite italic")}>
                        <td className="whitespace-nowrap">{formatDate(l.date)}</td>
                        <td className="whitespace-nowrap">
                          {l.entryId ? (
                            <Link href={`/accounting/journal/${l.entryId}`} className="num font-semibold hover:underline">
                              {l.entryNo}
                            </Link>
                          ) : null}
                        </td>
                        <td className="max-w-[420px]">{l.description}</td>
                        <td className="whitespace-nowrap">
                          {l.carried ? (
                            <Badge>{l.source}</Badge>
                          ) : l.href ? (
                            <Link href={l.href} className="hover:underline">
                              {l.source}
                            </Link>
                          ) : (
                            l.source
                          )}
                        </td>
                        <td className="r num">{l.debitSen ? rm(l.debitSen) : ""}</td>
                        <td className="r num">{l.creditSen ? rm(l.creditSen) : ""}</td>
                        <td className="r num whitespace-nowrap">{drcr(l.balanceSen)}</td>
                      </tr>
                    ))}
                    {acc.omitted === 0 && (
                      <tr className="bg-paper font-bold">
                        <td className="whitespace-nowrap">{formatDate(period.end)}</td>
                        <td />
                        <td>Closing balance</td>
                        <td />
                        <td className="r num">{rm(acc.debitSen)}</td>
                        <td className="r num">{rm(acc.creditSen)}</td>
                        <td className="r num whitespace-nowrap">{drcr(acc.closingSen)}</td>
                      </tr>
                    )}
                  </tbody>
                </Table>
              )}
            </CardBody>
          </Card>
        </>
      ) : (
        <Card>
          <CardHeader title="Accounts with a balance or entries" description={`${formatPeriod(period)} · choose an account to see its entries`} />
          <CardBody className="overflow-x-auto p-0">
            {gl.accounts.length === 0 ? (
              <EmptyState title="Nothing posted yet" description="Entries appear here once Shopify orders, purchases, payroll or journals are posted." />
            ) : (
              <Table>
                <thead>
                  <tr>
                    <th>Account</th>
                    <th className="r">Opening</th>
                    <th className="r">Debits</th>
                    <th className="r">Credits</th>
                    <th className="r">Closing</th>
                  </tr>
                </thead>
                <tbody>
                  {gl.accounts.map((a) => (
                    <tr key={a.code}>
                      <td>
                        <Link href={accountHref(a.code)} className="hover:underline">
                          <span className="num font-semibold">{a.code}</span> {a.name}
                        </Link>
                      </td>
                      <td className="r num whitespace-nowrap">{drcr(a.openingSen)}</td>
                      <td className="r num">{rm(a.debitSen)}</td>
                      <td className="r num">{rm(a.creditSen)}</td>
                      <td className="r num whitespace-nowrap">{drcr(a.closingSen)}</td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            )}
          </CardBody>
        </Card>
      )}
    </div>
  );
}
