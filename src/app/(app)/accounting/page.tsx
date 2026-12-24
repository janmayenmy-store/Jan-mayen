import Link from "next/link";
import { sql } from "drizzle-orm";
import { BarList, KpiCard } from "@/components/charts/kpi";
import { ActionButton } from "@/components/forms/action-button";
import { PeriodFilter } from "@/components/forms/filters";
import { Badge, Card, CardBody, CardHeader, DefinitionList, LinkButton, Notice, Table } from "@/components/ui";
import { requireUser } from "@/lib/auth/session";
import { can } from "@/lib/auth/rbac";
import { db } from "@/lib/db";
import { formatDate, formatPeriod, localDate, parsePeriod, previousPeriod } from "@/lib/dates";
import { formatMYR, formatPct } from "@/lib/money";
import { readParams, type SearchParams } from "@/lib/page";
import { getSettings } from "@/lib/settings";
import { openingInventoryPreview, receivables } from "@/lib/services/accounting";
import { listBankAccounts, listJournal, SOURCE_LABEL } from "@/lib/services/accounting-queries";
import { expensesByCategory, ledgerCoverage, profitAndLoss } from "@/lib/services/analytics/finance";
import { accountBalances } from "@/lib/services/ledger";

export const metadata = { title: "Accounting" };

/** Balance-sheet positions worth watching day to day, as at today. */
const WATCH = [
  { code: "1020", label: "Held by payment gateways", hint: "Collected online, not yet paid out to the bank" },
  { code: "1100", label: "Customer receivables", hint: "Orders awaiting payment", href: "/accounting/receivables" },
  { code: "1200", label: "Inventory at cost", hint: "Ledger value of stock", href: "/inventory/analysis" },
  { code: "2000", label: "Owed to suppliers", hint: "Posted supplier invoices not yet paid", href: "/purchasing/invoices" },
  { code: "2100", label: "Received, not invoiced", hint: "Goods received awaiting supplier invoices", href: "/purchasing/receipts" },
  { code: "2200", label: "SST payable", hint: "Tax collected on sales", href: "/accounting/tax" },
] as const;
const CREDIT_NATURE = new Set(["2000", "2100", "2200"]);

export default async function AccountingOverviewPage({ searchParams }: { searchParams: SearchParams }) {
  const user = await requireUser("accounting.view");
  const params = await readParams(searchParams);
  const period = parsePeriod(params, "mtd");
  const prev = previousPeriod(period);
  const today = localDate();
  const [pl, plPrev, coverage, banks, positions, expenses, recent, opening, acc, recv, einvoices] = await Promise.all([
    profitAndLoss(period),
    profitAndLoss(prev),
    ledgerCoverage(period),
    listBankAccounts(),
    accountBalances(db(), { to: today, codes: WATCH.map((w) => w.code) }),
    expensesByCategory(period),
    listJournal({ pageSize: 8 }),
    openingInventoryPreview(),
    getSettings("accounting"),
    receivables(),
    db()
      .execute(sql`SELECT COUNT(*)::int AS n FROM einvoice_documents`)
      .then((r) => Number((r.rows[0] as { n: number }).n)),
  ]);
  const qs = new URLSearchParams(Object.entries(params).filter(([k, v]) => v && ["period", "from", "to"].includes(k)) as [string, string][]).toString();
  const compareLabel = `vs ${formatPeriod(prev)}`;
  const balance = (code: string) => {
    const b = positions.find((p) => p.code === code);
    if (!b) return 0;
    return (CREDIT_NATURE.has(code) ? -b.netSen : b.netSen) / 100;
  };
  const activeBanks = banks.filter((b) => b.isActive);
  const cash = activeBanks.reduce((a, b) => a + b.ledgerBalance, 0);
  const unmatched = activeBanks.reduce((a, b) => a + b.unmatched, 0);
  const manage = can(user.role, "accounting.manage");

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <PeriodFilter basePath="/accounting" params={params} preset={period.preset} start={period.start} end={period.end} />
        <div className="flex flex-wrap gap-2">
          {manage && (
            <>
              <LinkButton href="/accounting/expenses/new" variant="primary">
                Record expense
              </LinkButton>
              <LinkButton href="/accounting/journal/new">Manual journal</LinkButton>
            </>
          )}
        </div>
      </div>

      {coverage.unpostedOrders > 0 && (
        <Notice tone="caution" title={`${coverage.unpostedOrders} order${coverage.unpostedOrders === 1 ? "" : "s"} in this period not yet posted`}>
          <div className="flex flex-wrap items-center gap-3">
            <span>Sales and profit below exclude them. If a posting failed, the reason is in the sync log (Settings → Sync).</span>
            {manage && (
              <ActionButton url="/api/accounting/post-orders" body={{ start: period.start, end: period.end }} size="sm" confirm={`Post the ${coverage.unpostedOrders} unposted order(s) in ${formatPeriod(period)} to the ledger?`}>
                Post them now
              </ActionButton>
            )}
          </div>
        </Notice>
      )}

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <KpiCard label="Net sales" value={formatMYR(pl.netSales)} current={pl.netSales} previous={plPrev.netSales} compareLabel={compareLabel} hint="After discounts and returns, excluding tax" href={`/accounting/statements?${qs}`} />
        <KpiCard label="Gross profit" value={formatMYR(pl.grossProfit)} current={pl.grossProfit} previous={plPrev.grossProfit} compareLabel={compareLabel} hint={`Margin ${formatPct(pl.grossMargin)}`} href={`/accounting/statements?${qs}`} />
        <KpiCard
          label="Marketing and operating costs"
          value={formatMYR(pl.totalMarketing + pl.totalOperatingExpenses)}
          current={pl.totalMarketing + pl.totalOperatingExpenses}
          previous={plPrev.totalMarketing + plPrev.totalOperatingExpenses}
          upIsGood={false}
          compareLabel={compareLabel}
          hint={`${formatMYR(pl.totalMarketing)} marketing`}
          href={`/accounting/expenses?${qs}`}
        />
        <KpiCard label="Net profit (management)" value={formatMYR(pl.netProfit)} current={pl.netProfit} previous={plPrev.netProfit} compareLabel={compareLabel} hint={`Net margin ${formatPct(pl.netMargin)}`} href={`/accounting/statements?${qs}`} />
      </div>

      <div className="grid gap-6 xl:grid-cols-3">
        <Card className="xl:col-span-2">
          <CardHeader
            title="Cash and bank"
            description={`Ledger balances as at ${formatDate(today)}. Reconcile against bank statements to confirm them.`}
            actions={<LinkButton href="/accounting/bank" size="sm">Reconcile</LinkButton>}
          />
          <CardBody className="p-0">
            {activeBanks.length === 0 ? (
              <p className="px-6 py-8 text-center text-[12.5px] text-mist">No bank accounts yet. Add one under Bank.</p>
            ) : (
              <Table>
                <thead>
                  <tr>
                    <th>Account</th>
                    <th className="r">Ledger balance</th>
                    <th className="r">Last statement balance</th>
                    <th className="r">To reconcile</th>
                  </tr>
                </thead>
                <tbody>
                  {activeBanks.map((b) => {
                    const diff = b.statementBalance === null ? null : Math.round((b.statementBalance - b.ledgerBalance) * 100) / 100;
                    return (
                      <tr key={b.id}>
                        <td>
                          <Link href={`/accounting/bank/${b.id}`} className="font-semibold hover:underline">
                            {b.name}
                          </Link>
                          <div className="text-[11.5px] text-mist">
                            {b.code}
                            {b.bankName ? ` · ${b.bankName}` : ""}
                            {b.accountNoMasked ? ` · ${b.accountNoMasked}` : ""}
                          </div>
                        </td>
                        <td className="r num font-semibold">{formatMYR(b.ledgerBalance)}</td>
                        <td className="r num">
                          {b.statementBalance === null ? <span className="text-mist">No statement imported</span> : formatMYR(b.statementBalance)}
                          {b.lastStatementDate && <div className="text-[11.5px] text-mist">{formatDate(b.lastStatementDate)}</div>}
                          {diff !== null && Math.abs(diff) >= 0.01 && <div className="text-[11.5px] text-caution">Differs by {formatMYR(diff)}</div>}
                        </td>
                        <td className="r">{b.unmatched ? <Badge tone="caution">{b.unmatched} lines</Badge> : <span className="text-mist">—</span>}</td>
                      </tr>
                    );
                  })}
                  <tr>
                    <td className="font-semibold">Total in bank accounts</td>
                    <td className="r num font-bold">{formatMYR(cash)}</td>
                    <td />
                    <td className="r">{unmatched ? <span className="num text-[12px] text-caution">{unmatched} lines</span> : null}</td>
                  </tr>
                </tbody>
              </Table>
            )}
          </CardBody>
        </Card>

        <Card>
          <CardHeader title="Controls" description="Settings that decide what the ledger contains." />
          <CardBody>
            <DefinitionList
              items={[
                {
                  label: "Period locked up to",
                  value: acc.lockDate ? (
                    <span>
                      {formatDate(acc.lockDate)}
                      <span className="block text-[11.5px] text-mist">Postings dated on or before this are rejected or moved to the next open day.</span>
                    </span>
                  ) : (
                    <span className="text-caution">Not locked{can(user.role, "accounting.lock") ? " · set it in Settings → Business rules after each month is closed" : ""}</span>
                  ),
                },
                { label: "Shopify auto-posting", value: acc.autoPostShopify ? "On: orders, refunds and payments post as they sync" : <span className="text-caution">Off: Shopify activity is not posted</span> },
                { label: "SST registration", value: acc.sstRegistered ? "Registered" : "Not registered (Settings → Business rules)" },
                {
                  label: "Opening inventory",
                  value: opening.posted ? (
                    <Link href={`/accounting/journal/${opening.posted.id}`} className="hover:underline">
                      Posted {opening.posted.entryNo}
                    </Link>
                  ) : opening.value > 0 ? (
                    <Link href="/accounting/accounts#opening" className="text-caution hover:underline">
                      {formatMYR(opening.value)} of opening stock not yet posted
                    </Link>
                  ) : (
                    <span className="text-mist">No costed opening stock</span>
                  ),
                },
                { label: "Receivables", value: recv.length ? <Link href="/accounting/receivables" className="hover:underline">{recv.length} unpaid orders</Link> : "None" },
                { label: "e-Invoice documents", value: einvoices ? <Link href="/accounting/einvoices" className="hover:underline">{einvoices} prepared</Link> : <Link href="/accounting/einvoices" className="hover:underline">None prepared</Link> },
              ]}
            />
          </CardBody>
        </Card>
      </div>

      <div className="grid gap-6 xl:grid-cols-3">
        <Card>
          <CardHeader title="Working capital" description={`As at ${formatDate(today)}, from the ledger`} />
          <CardBody>
            <ul className="divide-y divide-line">
              {WATCH.map((w) => {
                const v = balance(w.code);
                const label = "href" in w ? (
                  <Link href={w.href} className="hover:underline">
                    {w.label}
                  </Link>
                ) : (
                  w.label
                );
                return (
                  <li key={w.code} className="flex items-baseline justify-between gap-3 py-2.5">
                    <span className="min-w-0">
                      <span className="text-[13px] font-medium text-ink">{label}</span>
                      <span className="block text-[11.5px] text-mist">
                        {w.code} · {w.hint}
                      </span>
                      {w.code === "1200" && v < 0 && !opening.posted && (
                        <span className="block text-[11.5px] text-caution">Negative because opening stock is not posted yet: sales have taken cost out of stock the ledger never received.</span>
                      )}
                    </span>
                    <span className="num shrink-0 text-[13px] font-semibold">{formatMYR(v)}</span>
                  </li>
                );
              })}
            </ul>
          </CardBody>
        </Card>

        <Card>
          <CardHeader title="Expenses by category" description={formatPeriod(period)} actions={<Link href={`/accounting/expenses?${qs}`} className="text-[12.5px] font-semibold hover:underline">All expenses</Link>} />
          <CardBody>
            <BarList
              items={expenses.slice(0, 8).map((e) => ({ label: e.category, value: e.amount, sub: `${e.account} · ${e.count} expense${e.count === 1 ? "" : "s"}${e.isMarketing ? " · marketing" : ""}` }))}
              format={formatMYR}
              emptyText="No expenses recorded in this period. Payroll, gateway fees and supplier invoices post separately."
            />
          </CardBody>
        </Card>

        <Card>
          <CardHeader title="Latest entries" actions={<Link href="/accounting/journal" className="text-[12.5px] font-semibold hover:underline">Journal</Link>} />
          <CardBody className="p-0">
            {recent.rows.length === 0 ? (
              <p className="px-6 py-8 text-center text-[12.5px] text-mist">Nothing posted yet.</p>
            ) : (
              <ul className="divide-y divide-line">
                {recent.rows.map((e) => (
                  <li key={e.id} className="flex items-start justify-between gap-3 px-6 py-3">
                    <span className="min-w-0">
                      <Link href={`/accounting/journal/${e.id}`} className="num text-[12.5px] font-semibold hover:underline">
                        {e.entryNo}
                      </Link>
                      <span className="block truncate text-[12px] text-graphite" title={e.description}>
                        {e.description}
                      </span>
                      <span className="block text-[11px] text-mist">
                        {formatDate(e.date)} · {SOURCE_LABEL[e.sourceType] ?? e.sourceType}
                      </span>
                    </span>
                    <span className="num shrink-0 text-[12.5px]">{formatMYR(e.amount)}</span>
                  </li>
                ))}
              </ul>
            )}
          </CardBody>
        </Card>
      </div>
    </div>
  );
}
