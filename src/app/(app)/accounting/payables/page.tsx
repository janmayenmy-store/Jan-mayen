import Link from "next/link";
import { KpiCard } from "@/components/charts/kpi";
import { ExportLinks } from "@/components/export-links";
import { Button, Card, CardBody, CardHeader, EmptyState, Field, Input, Notice, Table } from "@/components/ui";
import { requireUser } from "@/lib/auth/session";
import { cn } from "@/lib/cn";
import { formatDate, localDate } from "@/lib/dates";
import { ACC } from "@/lib/db/seed-data";
import { formatMYR } from "@/lib/money";
import { readParams, type SearchParams } from "@/lib/page";
import { AGEING_BUCKETS, AGEING_LABELS, payablesAgeing, type OpenItem } from "@/lib/services/payables-reports";

export const metadata = { title: "Payables ageing" };

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const KIND = { invoice: "Invoice", payment: "Unallocated payment", credit_note: "Unapplied credit note" } as const;
const HREF = { invoice: "/purchasing/invoices", payment: "/purchasing/payments", credit_note: "/purchasing/credit-notes" } as const;
const COLS = [...AGEING_BUCKETS, "unapplied"] as const;
const COL_LABEL = { ...AGEING_LABELS, unapplied: "Unapplied" };

const money = (n: number) => (n ? formatMYR(n) : <span className="text-mist">—</span>);

export default async function PayablesPage({ searchParams }: { searchParams: SearchParams }) {
  await requireUser("accounting.view");
  const params = await readParams(searchParams);
  const today = localDate();
  const asOf = params.asOf && DATE.test(params.asOf) ? params.asOf : today;
  const a = await payablesAgeing(asOf);
  const overdue = a.totals.buckets.d1_30 + a.totals.buckets.d31_60 + a.totals.buckets.d61_90 + a.totals.buckets.d90;
  const cols = COLS.filter((c) => c !== "unapplied" || a.totals.buckets.unapplied !== 0);
  const bySupplier = new Map<string, OpenItem[]>();
  for (const it of a.items) bySupplier.set(it.supplier, [...(bySupplier.get(it.supplier) ?? []), it]);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <form method="get" className="no-print flex flex-wrap items-end gap-3">
          <Field label="As at">
            <Input type="date" name="asOf" defaultValue={asOf} max={today} />
          </Field>
          <Button type="submit">Show</Button>
        </form>
        <ExportLinks href={`/api/accounting/payables/export?asOf=${asOf}`} />
      </div>

      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <KpiCard label="Owed to suppliers" value={formatMYR(a.totals.total)} hint={`Open items at ${formatDate(asOf)}`} />
        <KpiCard label="Overdue" value={formatMYR(Math.round(overdue * 100) / 100)} hint="Past the invoice due date" />
        <KpiCard label={`Ledger ${ACC.payable} Trade payables`} value={formatMYR(a.totals.ledger)} />
        <KpiCard label="Open items less ledger" value={formatMYR(a.totals.difference)} />
      </div>

      {a.totals.difference !== 0 && (
        <Notice tone="info" title="The open items and the ledger differ">
          The difference by supplier is shown below. Usual causes: month-end exchange revaluation (posted to the ledger, not to the invoices), manual journals to {ACC.payable}, and ledger lines with no supplier named. The balance sheet uses the ledger.
        </Notice>
      )}

      <Card>
        <CardHeader title={`Ageing by supplier at ${formatDate(asOf)}`} description="Supplier invoices posted on or before the date, less payments and credit notes applied by then, aged by days past the due date. Amounts in MYR at the rate each document was booked." />
        <CardBody className="p-0">
          {a.suppliers.length === 0 ? (
            <EmptyState title="Nothing owed" description="No supplier invoices are open at this date." />
          ) : (
            <Table>
              <thead>
                <tr>
                  <th>Supplier</th>
                  {cols.map((c) => (
                    <th key={c} className="r">
                      {COL_LABEL[c]}
                    </th>
                  ))}
                  <th className="r">Total</th>
                  <th className="r">Ledger</th>
                  <th className="r">Difference</th>
                </tr>
              </thead>
              <tbody>
                {a.suppliers.map((s) => (
                  <tr key={s.supplierId ?? "none"}>
                    <td>
                      {s.supplierId ? (
                        <Link href={`/suppliers/${s.supplierId}`} className="font-medium hover:underline">
                          {s.supplier}
                        </Link>
                      ) : (
                        s.supplier
                      )}
                    </td>
                    {cols.map((c) => (
                      <td key={c} className="r num">
                        {money(s.buckets[c])}
                      </td>
                    ))}
                    <td className="r num font-semibold">{formatMYR(s.total)}</td>
                    <td className="r num">{formatMYR(s.ledger)}</td>
                    <td className={cn("r num", s.difference !== 0 && "text-negative")}>{money(s.difference)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr className="font-semibold">
                  <td>Total</td>
                  {cols.map((c) => (
                    <td key={c} className="r num">
                      {formatMYR(a.totals.buckets[c])}
                    </td>
                  ))}
                  <td className="r num">{formatMYR(a.totals.total)}</td>
                  <td className="r num">{formatMYR(a.totals.ledger)}</td>
                  <td className="r num">{formatMYR(a.totals.difference)}</td>
                </tr>
              </tfoot>
            </Table>
          )}
        </CardBody>
      </Card>

      {a.items.length > 0 && (
        <Card>
          <CardHeader title="Open items" description="Each invoice still owed, and each payment or credit note not yet set against an invoice." />
          <CardBody className="p-0">
            <Table>
              <thead>
                <tr>
                  <th>Supplier</th>
                  <th>Document</th>
                  <th>Type</th>
                  <th>Supplier ref.</th>
                  <th>Date</th>
                  <th>Due</th>
                  <th className="r">Days overdue</th>
                  <th className="r">Outstanding</th>
                </tr>
              </thead>
              <tbody>
                {[...bySupplier.entries()].flatMap(([, items]) =>
                  items.map((it) => (
                    <tr key={`${it.kind}:${it.id}`}>
                      <td>{it.supplier}</td>
                      <td className="whitespace-nowrap">
                        <Link href={`${HREF[it.kind]}/${it.id}`} className="font-medium hover:underline">
                          {it.ref}
                        </Link>
                      </td>
                      <td className="whitespace-nowrap text-[12.5px] text-graphite">{KIND[it.kind]}</td>
                      <td>{it.supplierRef ?? <span className="text-mist">—</span>}</td>
                      <td className="whitespace-nowrap">{formatDate(it.date)}</td>
                      <td className="whitespace-nowrap">{it.dueDate ? formatDate(it.dueDate) : <span className="text-mist">—</span>}</td>
                      <td className={cn("r num", (it.daysOverdue ?? 0) > 0 && "text-negative")}>{it.daysOverdue === null ? <span className="text-mist">—</span> : Math.max(0, it.daysOverdue)}</td>
                      <td className="r num">{formatMYR(it.amount)}</td>
                    </tr>
                  )),
                )}
              </tbody>
            </Table>
          </CardBody>
        </Card>
      )}
    </div>
  );
}
