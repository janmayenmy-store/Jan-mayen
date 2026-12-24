import Link from "next/link";
import { KpiCard } from "@/components/charts/kpi";
import { ExportLinks } from "@/components/export-links";
import { PeriodFilter, SelectFilter } from "@/components/forms/filters";
import { Badge, Card, CardBody, CardHeader, EmptyState, Notice, Table } from "@/components/ui";
import { requireUser } from "@/lib/auth/session";
import { can } from "@/lib/auth/rbac";
import { cn } from "@/lib/cn";
import { addDays, daysBetween, formatDate, formatPeriod, parsePeriod } from "@/lib/dates";
import { formatMYR } from "@/lib/money";
import { readParams, type SearchParams } from "@/lib/page";
import { DUE_TYPES, TIMING_LABELS, filterRows, paymentsDue, type DueRow, type Timing } from "@/lib/services/payments-due";

export const metadata = { title: "Payments due" };

const TIMING_TONE: Record<Timing, "negative" | "caution" | "neutral" | "info"> = { overdue: "negative", this_week: "caution", later: "neutral", no_date: "info" };

function When({ r, today }: { r: DueRow; today: string }) {
  if (r.status === "paid") return <Badge tone="positive">Paid {formatDate(r.paidOn)}</Badge>;
  const t = r.timing!;
  if (t === "overdue") return <Badge tone="negative">{daysBetween(r.dueDate!, today)} day(s) overdue</Badge>;
  if (t === "no_date") return <Badge tone="info">No set date</Badge>;
  const days = daysBetween(today, r.dueDate!);
  return <Badge tone={TIMING_TONE[t]}>{days === 0 ? "Due today" : `Due in ${days} day(s)`}</Badge>;
}

export default async function PaymentsDuePage({ searchParams }: { searchParams: SearchParams }) {
  const user = await requireUser("accounting.view");
  const params = await readParams(searchParams);
  const period = parsePeriod(params, "30d");
  const payroll = can(user.role, "payroll.view");
  const d = await paymentsDue({ paidFrom: period.start, paidTo: period.end, payroll });
  const status = params.status === "paid" || params.status === "all" ? params.status : "unpaid";
  const rows = filterRows(d.rows, { status, type: params.type, timing: status === "paid" ? undefined : params.timing });
  const qs = new URLSearchParams(Object.entries({ period: params.period, from: params.from, to: params.to, status, type: params.type, timing: params.timing }).filter(([, v]) => v) as [string, string][]).toString();
  const types = (Object.keys(DUE_TYPES) as (keyof typeof DUE_TYPES)[]).filter((t) => payroll || (t !== "salaries" && t !== "statutory" && t !== "claim"));
  const off = d.checks.filter((c) => c.difference !== 0);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <SelectFilter
            basePath="/accounting/payments-due"
            params={{ ...params, status: status === "unpaid" ? undefined : status }}
            name="status"
            label="Status"
            emptyLabel="Still to pay"
            options={[
              { value: "paid", label: "Paid" },
              { value: "all", label: "Paid and unpaid" },
            ]}
          />
          <SelectFilter basePath="/accounting/payments-due" params={params} name="type" label="Type" emptyLabel="All types" options={types.map((t) => ({ value: t, label: DUE_TYPES[t] }))} />
          {status !== "paid" && (
            <SelectFilter basePath="/accounting/payments-due" params={params} name="timing" label="When" emptyLabel="Any due date" options={(Object.keys(TIMING_LABELS) as Timing[]).map((t) => ({ value: t, label: TIMING_LABELS[t] }))} />
          )}
          {status !== "unpaid" && <PeriodFilter basePath="/accounting/payments-due" params={params} preset={period.preset} start={period.start} end={period.end} />}
        </div>
        <ExportLinks href={`/api/accounting/payments-due/export?${qs}`} />
      </div>

      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <KpiCard label="Still to pay" value={formatMYR(d.totals.unpaid)} hint={`At ${formatDate(d.today)}`} />
        <KpiCard label="Overdue" value={formatMYR(d.totals.overdue)} hint={d.totals.overdueCount ? `${d.totals.overdueCount} item(s) past the due date` : "Nothing past its due date"} />
        <KpiCard label="Due within 7 days" value={formatMYR(d.totals.thisWeek)} hint={`To ${formatDate(addDays(d.today, 7))}`} />
        <KpiCard label="Paid" value={formatMYR(d.totals.paid)} hint={formatPeriod(period)} />
      </div>

      <Card>
        <CardHeader
          title={status === "paid" ? `Paid ${formatPeriod(period)}` : status === "all" ? "Still to pay, and paid in the period" : "Still to pay"}
          description="Each row links to where the payment is recorded. Pay through the bank or the agency's portal first, then record it there: this list updates by itself."
        />
        <CardBody className="p-0">
          {rows.length === 0 ? (
            <EmptyState title={status === "paid" ? "Nothing paid in this period" : "Nothing to pay"} description={status === "paid" ? "Choose another period to see earlier payments." : "No unpaid supplier invoices, salaries, contributions, claims or taxes."} />
          ) : (
            <Table>
              <thead>
                <tr>
                  <th>Status</th>
                  <th>Due</th>
                  <th>Type</th>
                  <th>Pay to</th>
                  <th>Reference</th>
                  <th>Description</th>
                  <th className="r">Amount</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.key}>
                    <td className="whitespace-nowrap">
                      <When r={r} today={d.today} />
                    </td>
                    <td className="whitespace-nowrap">{r.dueDate ? formatDate(r.dueDate) : <span className="text-mist">—</span>}</td>
                    <td className="whitespace-nowrap text-[12.5px] text-graphite">{DUE_TYPES[r.type]}</td>
                    <td>{r.payee}</td>
                    <td className="whitespace-nowrap">{r.reference}</td>
                    <td className="text-[13px]">
                      {r.description}
                      {r.paidReference && <span className="block text-[12px] text-mist">Ref. {r.paidReference}</span>}
                    </td>
                    <td className={cn("r num", r.amount < 0 && "text-graphite")}>{formatMYR(r.amount)}</td>
                    <td className="whitespace-nowrap text-right">
                      <Link href={r.href} className="text-[13px] font-medium hover:underline">
                        {r.action} →
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                {(["unpaid", "paid"] as const)
                  .filter((st) => rows.some((r) => r.status === st))
                  .map((st) => {
                    const part = rows.filter((r) => r.status === st);
                    return (
                      <tr key={st} className="font-semibold">
                        <td colSpan={6}>
                          {st === "unpaid" ? "Still to pay" : "Paid"} ({part.length} item{part.length === 1 ? "" : "s"})
                        </td>
                        <td className="r num">{formatMYR(Math.round(part.reduce((a, r) => a + r.amount, 0) * 100) / 100)}</td>
                        <td />
                      </tr>
                    );
                  })}
              </tfoot>
            </Table>
          )}
        </CardBody>
      </Card>

      {d.notes.length > 0 && (
        <Notice tone="info" title="About this list">
          <ul className="list-disc space-y-1 pl-5">
            {d.notes.map((n) => (
              <li key={n}>{n}</li>
            ))}
          </ul>
        </Notice>
      )}

      <Card>
        <CardHeader
          title="Check against the ledger"
          description="What the list says is still owed, against the balance of each payable account. A difference usually means a payment made in the bank but not recorded in the ERP, or a manual journal to the account."
        />
        <CardBody className="p-0">
          <Table>
            <thead>
              <tr>
                <th>Account</th>
                <th>Payable</th>
                <th className="r">Still to pay (list)</th>
                <th className="r">Ledger balance</th>
                <th className="r">Difference</th>
              </tr>
            </thead>
            <tbody>
              {d.checks.map((c) => (
                <tr key={c.account}>
                  <td className="whitespace-nowrap">
                    <Link href={`/accounting/ledger?account=${c.account}`} className="hover:underline">
                      {c.account}
                    </Link>
                  </td>
                  <td>
                    {c.label}
                    {c.note && <span className="block text-[12px] text-mist">{c.note}</span>}
                  </td>
                  <td className="r num">{formatMYR(c.list)}</td>
                  <td className="r num">{formatMYR(c.ledger)}</td>
                  <td className={cn("r num", c.difference !== 0 && "font-semibold text-negative")}>{c.difference === 0 ? <Badge tone="positive">Agrees</Badge> : formatMYR(c.difference)}</td>
                </tr>
              ))}
            </tbody>
          </Table>
        </CardBody>
      </Card>
      {off.length > 0 && (
        <Notice tone="caution" title={`${off.length} payable account(s) do not agree with the list`}>
          Open the account in the general ledger to find the entries that are not on the list.
        </Notice>
      )}
    </div>
  );
}

