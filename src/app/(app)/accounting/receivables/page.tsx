import Link from "next/link";
import { ExportLinks } from "@/components/export-links";
import { KpiCard } from "@/components/charts/kpi";
import { Badge, Card, CardBody, CardHeader, EmptyState, Notice, Table } from "@/components/ui";
import { requireUser } from "@/lib/auth/session";
import { can } from "@/lib/auth/rbac";
import { db } from "@/lib/db";
import { formatDate, localDate } from "@/lib/dates";
import { formatMYR } from "@/lib/money";
import { label } from "@/lib/status";
import { receivables } from "@/lib/services/accounting";
import { customerRef } from "@/lib/services/customers";
import { accountBalances } from "@/lib/services/ledger";

export const metadata = { title: "Receivables" };

const BUCKETS = [
  { key: "0-7", label: "0–7 days", test: (d: number) => d <= 7 },
  { key: "8-30", label: "8–30 days", test: (d: number) => d > 7 && d <= 30 },
  { key: "31-60", label: "31–60 days", test: (d: number) => d > 30 && d <= 60 },
  { key: "60+", label: "Over 60 days", test: (d: number) => d > 60 },
];

export default async function ReceivablesPage() {
  const user = await requireUser("accounting.view");
  const pii = can(user.role, "customers.pii");
  const [rows, [ledger]] = await Promise.all([receivables(), accountBalances(db(), { to: localDate(), codes: ["1100"] })]);
  const total = rows.reduce((a, r) => a + r.outstanding, 0);
  const ledgerBalance = (ledger?.netSen ?? 0) / 100;
  const gap = Math.round((ledgerBalance - total) * 100) / 100;

  return (
    <div className="space-y-6">
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-5">
        <KpiCard label="Outstanding" value={formatMYR(total)} hint={`${rows.length} order${rows.length === 1 ? "" : "s"}`} />
        {BUCKETS.map((b) => {
          const sel = rows.filter((r) => b.test(r.ageDays));
          return <KpiCard key={b.key} label={b.label} value={formatMYR(sel.reduce((a, r) => a + r.outstanding, 0))} hint={`${sel.length} order${sel.length === 1 ? "" : "s"}`} />;
        })}
      </div>

      {Math.abs(gap) >= 0.01 && (
        <Notice tone="caution" title={`Ledger receivable (1100) is ${formatMYR(ledgerBalance)}, ${formatMYR(Math.abs(gap))} ${gap > 0 ? "more" : "less"} than the orders below`}>
          Usually orders not yet posted, payments recorded in Shopify but not yet synced, or payouts booked directly against 1100. Check the journal for account 1100.
        </Notice>
      )}

      <Card>
        <CardHeader
          title="Unpaid and part-paid orders"
          description="Counted orders whose payment Shopify has not recorded in full, such as bank-transfer or cash-on-delivery orders. Supplier balances are under Purchasing → Invoices."
          actions={<ExportLinks href="/api/accounting/receivables/export" />}
        />
        <CardBody className="p-0">
          {rows.length === 0 ? (
            <EmptyState title="Nothing outstanding" description="Every counted order is fully paid." />
          ) : (
            <Table>
              <thead>
                <tr>
                  <th>Order</th>
                  <th>Customer</th>
                  <th>Payment</th>
                  <th className="r">Total</th>
                  <th className="r">Received</th>
                  <th className="r">Outstanding</th>
                  <th className="r">Age</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.orderId}>
                    <td className="whitespace-nowrap">
                      <Link href={`/orders/${r.orderId}`} className="num font-semibold hover:underline">
                        {r.orderNumber}
                      </Link>
                      <div className="text-[11.5px] text-mist">{formatDate(r.processedAt)}</div>
                    </td>
                    <td>
                      {r.customerId ? (
                        <Link href={`/customers/${r.customerId}`} className="hover:underline">
                          {pii ? r.customer : customerRef(r.customerId)}
                        </Link>
                      ) : (
                        <span className="text-mist">Guest / unknown</span>
                      )}
                    </td>
                    <td>
                      {r.gateway ?? "—"}
                      {r.financialStatus && <div className="text-[11.5px] text-mist">{label(r.financialStatus)}</div>}
                    </td>
                    <td className="r num">{formatMYR(r.total)}</td>
                    <td className="r num">{formatMYR(r.received)}</td>
                    <td className="r num font-semibold">{formatMYR(r.outstanding)}</td>
                    <td className="r">{r.ageDays > 30 ? <Badge tone="caution">{r.ageDays}d</Badge> : <span className="num">{r.ageDays}d</span>}</td>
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
