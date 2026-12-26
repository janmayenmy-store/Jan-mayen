import Link from "next/link";
import { KpiCard } from "@/components/charts/kpi";
import { ExportLinks } from "@/components/export-links";
import { PeriodFilter, SearchBox, SelectFilter } from "@/components/forms/filters";
import { Badge, Card, CardBody, CardHeader, EmptyState, LinkButton, Notice, Table } from "@/components/ui";
import { requireUser } from "@/lib/auth/session";
import { can } from "@/lib/auth/rbac";
import { formatDate, formatPeriod, parsePeriod } from "@/lib/dates";
import { formatMYR } from "@/lib/money";
import { readParams, type SearchParams } from "@/lib/page";
import { VOUCHER_KINDS, VOUCHER_STATUSES, listVouchers, voucherCounts, vouchersAwaiting } from "@/lib/services/vouchers";
import { VoucherStatusBadge } from "./status-badge";

export const metadata = { title: "Payment vouchers" };

export default async function VouchersPage({ searchParams }: { searchParams: SearchParams }) {
  const user = await requireUser("accounting.view");
  const params = await readParams(searchParams);
  const period = parsePeriod(params, "ytd");
  const status = params.status ?? "";
  const [rows, counts, awaiting] = await Promise.all([
    listVouchers({ status: status || undefined, kind: params.kind, q: params.q, from: status === "open" ? undefined : period.start, to: status === "open" ? undefined : period.end }),
    voucherCounts(),
    can(user.role, "accounting.approve") ? vouchersAwaiting(user.id) : Promise.resolve([]),
  ]);
  const qs = new URLSearchParams(Object.entries({ period: params.period, from: params.from, to: params.to, status, kind: params.kind, q: params.q }).filter(([, v]) => v) as [string, string][]).toString();
  const total = rows.reduce((a, r) => a + Number(r.v.amount), 0);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <SelectFilter
            basePath="/accounting/vouchers"
            params={params}
            name="status"
            label="Status"
            emptyLabel="Any status"
            options={[{ value: "open", label: "Open (not yet paid)" }, ...Object.entries(VOUCHER_STATUSES).map(([value, label]) => ({ value, label }))]}
          />
          <SelectFilter basePath="/accounting/vouchers" params={params} name="kind" label="Type" emptyLabel="All types" options={Object.entries(VOUCHER_KINDS).map(([value, label]) => ({ value, label }))} />
          {status !== "open" && <PeriodFilter basePath="/accounting/vouchers" params={params} preset={period.preset} start={period.start} end={period.end} />}
          <SearchBox basePath="/accounting/vouchers" params={params} placeholder="Voucher, payee or bank ref." />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <ExportLinks href={`/api/vouchers/export?${qs}`} />
          {can(user.role, "accounting.manage") && (
            <LinkButton href="/accounting/vouchers/new" variant="primary">
              New payment voucher
            </LinkButton>
          )}
        </div>
      </div>

      {awaiting.length > 0 && (
        <Notice tone="caution" title={`${awaiting.length} voucher(s) waiting for approval`}>
          {awaiting.slice(0, 5).map((a, i) => (
            <span key={a.id}>
              {i > 0 && " · "}
              <Link href={`/accounting/vouchers/${a.id}`} className="font-semibold hover:underline">
                {a.voucherNo}
              </Link>{" "}
              {a.payee} {formatMYR(Number(a.amount))}
            </span>
          ))}
          {awaiting.length > 5 && ` and ${awaiting.length - 5} more`}
        </Notice>
      )}

      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <KpiCard label="Waiting for approval" value={formatMYR(counts.submitted?.total ?? 0)} hint={`${counts.submitted?.n ?? 0} voucher(s)`} />
        <KpiCard label="Approved – ready to pay" value={formatMYR(counts.approved?.total ?? 0)} hint={`${counts.approved?.n ?? 0} voucher(s)`} />
        <KpiCard label="Drafts and rejected" value={formatMYR((counts.draft?.total ?? 0) + (counts.rejected?.total ?? 0))} hint={`${(counts.draft?.n ?? 0) + (counts.rejected?.n ?? 0)} voucher(s) with the preparer`} />
        <KpiCard label="Paid (all time)" value={formatMYR(counts.paid?.total ?? 0)} hint={`${counts.paid?.n ?? 0} voucher(s)`} />
      </div>

      <Card>
        <CardHeader
          title={status === "open" ? "Open vouchers" : `Vouchers ${formatPeriod(period)}`}
          description="Every payment out of the business has a voucher. Supplier and expense payments are approved before the money is paid and post only when marked paid; salaries, statutory payments, claims and withholding tax are approved in their own module and get a voucher when paid."
        />
        <CardBody className="p-0">
          {rows.length === 0 ? (
            <EmptyState title="No payment vouchers" description="Choose another period or status, or prepare a new voucher." />
          ) : (
            <Table>
              <thead>
                <tr>
                  <th>Voucher</th>
                  <th>Status</th>
                  <th>Type</th>
                  <th>Pay to</th>
                  <th>Details</th>
                  <th>Date</th>
                  <th className="r">Amount</th>
                  <th>Approved by</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.v.id}>
                    <td className="whitespace-nowrap">
                      <Link href={`/accounting/vouchers/${r.v.id}`} className="font-semibold hover:underline">
                        {r.v.voucherNo}
                      </Link>
                    </td>
                    <td className="whitespace-nowrap">
                      <VoucherStatusBadge status={r.v.status} />
                      {r.reconciledAt && (
                        <span className="ml-1">
                          <Badge tone="positive">Reconciled</Badge>
                        </span>
                      )}
                    </td>
                    <td className="whitespace-nowrap text-[12.5px] text-graphite">{VOUCHER_KINDS[r.v.kind]}</td>
                    <td>{r.v.payee}</td>
                    <td className="max-w-[320px] text-[13px]">
                      {r.v.description}
                      {r.v.bankReference && <span className="block text-[12px] text-mist">Ref. {r.v.bankReference}</span>}
                    </td>
                    <td className="whitespace-nowrap text-[13px]">
                      {r.v.paidDate ? formatDate(r.v.paidDate) : r.v.plannedDate ? <span className="text-mist">Planned {formatDate(r.v.plannedDate)}</span> : "—"}
                    </td>
                    <td className="r num">{formatMYR(Number(r.v.amount))}</td>
                    <td className="whitespace-nowrap text-[12.5px] text-graphite">{r.approvedByName ?? (r.v.recordedDirectly ? "Recorded directly" : r.v.status === "approved" || r.v.status === "paid" ? "Not needed" : "—")}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr className="font-semibold">
                  <td colSpan={6}>
                    {rows.length} voucher{rows.length === 1 ? "" : "s"}
                  </td>
                  <td className="r num">{formatMYR(Math.round(total * 100) / 100)}</td>
                  <td />
                </tr>
              </tfoot>
            </Table>
          )}
        </CardBody>
      </Card>
    </div>
  );
}
