import Link from "next/link";
import { notFound } from "next/navigation";
import { ExportLinks } from "@/components/export-links";
import { Button, Card, CardBody, CardHeader, EmptyState, Field, Input, Notice, Table } from "@/components/ui";
import { requireUser } from "@/lib/auth/session";
import { cn } from "@/lib/cn";
import { formatDate, localDate } from "@/lib/dates";
import { formatMYR } from "@/lib/money";
import { readParams, type SearchParams } from "@/lib/page";
import { BankRecError, bankReconciliationStatement, type OutstandingLedgerItem } from "@/lib/services/bank-reconciliation";

export const metadata = { title: "Bank reconciliation statement" };

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const AMOUNT = /^-?\d+(\.\d{1,2})?$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function LedgerItems({ title, description, items, total }: { title: string; description: string; items: OutstandingLedgerItem[]; total: number }) {
  return (
    <Card>
      <CardHeader title={`${title} (${items.length})`} description={description} actions={<span className="num text-[14px] font-semibold">{formatMYR(total)}</span>} />
      <CardBody className="p-0">
        {items.length === 0 ? (
          <div className="p-5 text-[13px] text-graphite">None.</div>
        ) : (
          <Table>
            <thead>
              <tr>
                <th>Date</th>
                <th>Entry</th>
                <th>Source</th>
                <th>Description</th>
                <th className="r">Amount</th>
              </tr>
            </thead>
            <tbody>
              {items.map((x) => (
                <tr key={x.lineId}>
                  <td className="whitespace-nowrap">{formatDate(x.date)}</td>
                  <td className="whitespace-nowrap">
                    <Link href={`/accounting/journal/${x.entryId}`} className="font-medium hover:underline">
                      {x.entryNo}
                    </Link>
                  </td>
                  <td className="whitespace-nowrap">
                    {x.href ? (
                      <Link href={x.href} className="hover:underline">
                        {x.source}
                      </Link>
                    ) : (
                      x.source
                    )}
                  </td>
                  <td>{x.description}</td>
                  <td className="r num">{formatMYR(x.amount)}</td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </CardBody>
    </Card>
  );
}

export default async function BankStatementPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: SearchParams }) {
  await requireUser("accounting.view");
  const { id } = await params;
  if (!UUID.test(id)) notFound();
  const q = await readParams(searchParams);
  const today = localDate();
  const asOf = q.asOf && DATE.test(q.asOf) ? q.asOf : today;
  const enteredRaw = (q.statementBalance ?? "").trim().replace(/,/g, "");
  const enteredValid = enteredRaw !== "" && AMOUNT.test(enteredRaw);
  const entered = enteredValid ? Number(enteredRaw) : null;

  let r;
  try {
    r = await bankReconciliationStatement(id, asOf, entered);
  } catch (e) {
    if (e instanceof BankRecError) notFound();
    throw e;
  }

  const exportQs = new URLSearchParams({ asOf, ...(entered !== null ? { statementBalance: enteredRaw } : {}) }).toString();
  const rows: { label: string; amount: number | null; kind?: "heading" | "total" | "diff" }[] = [
    { label: `Balance per bank statement at ${formatDate(asOf)}${r.statementBalanceSource === "entered" ? " (entered)" : ""}`, amount: r.statementBalance, kind: "heading" },
    { label: `Add: deposits in transit (${r.deposits.length})`, amount: r.depositsInTransit },
    { label: `Less: unpresented payments (${r.payments.length})`, amount: r.unpresentedPayments },
    { label: "Adjusted bank balance", amount: r.adjustedBank, kind: "total" },
    { label: `Balance per ledger, ${r.bank.code} ${r.bank.accountName}`, amount: r.ledgerBalance, kind: "heading" },
    { label: `Add/(less): statement items not yet in the ledger (${r.onlyOnStatement.length})`, amount: r.notInLedger },
    { label: "Adjusted ledger balance", amount: r.adjustedLedger, kind: "total" },
    { label: "Difference", amount: r.difference, kind: "diff" },
  ];

  return (
    <div className="space-y-6">
      <div>
        <Link href={`/accounting/bank/${id}`} className="text-[13px] font-medium text-graphite hover:text-ink">
          ← {r.bank.name}
        </Link>
        <h2 className="mt-1 text-[22px] font-bold tracking-tight">Bank reconciliation statement</h2>
        <p className="text-[13px] text-graphite">
          {r.bank.name}
          {r.bank.bankName ? ` · ${r.bank.bankName}` : ""}
          {r.bank.accountNo ? ` · ${r.bank.accountNo}` : ""} · ledger account {r.bank.code}
        </p>
      </div>

      <div className="flex flex-wrap items-end justify-between gap-3">
        <form method="get" className="no-print flex flex-wrap items-end gap-3">
          <Field label="As at">
            <Input type="date" name="asOf" defaultValue={asOf} max={today} />
          </Field>
          <Field label="Statement balance (RM)" hint={r.importedStatementBalance !== null ? `Imported: ${formatMYR(r.importedStatementBalance)}` : "From the bank statement"}>
            <Input name="statementBalance" inputMode="decimal" defaultValue={enteredValid ? enteredRaw : ""} placeholder={r.importedStatementBalance !== null ? r.importedStatementBalance.toFixed(2) : "0.00"} />
          </Field>
          <Button type="submit">Show</Button>
        </form>
        <ExportLinks href={`/api/accounting/bank-accounts/${id}/reconciliation?${exportQs}`} />
      </div>

      {enteredRaw !== "" && !enteredValid && <Notice tone="negative">Enter the statement balance as a number with up to two decimals, for example 12500.00 or -310.45.</Notice>}
      {r.statementLines === 0 ? (
        <Notice tone="caution" title="No statement imported">
          Import the bank statement on the <Link href={`/accounting/bank/${id}`} className="underline">bank account page</Link> first. Until then every ledger line shows as outstanding.
        </Notice>
      ) : r.statementBalanceSource === "missing" ? (
        <Notice tone="caution" title="Statement balance needed">
          The imported statement lines carry no running balance. Enter the closing balance shown on the bank statement at {formatDate(asOf)} to complete the reconciliation. The ERP does not work it out from the lines.
        </Notice>
      ) : r.difference === 0 ? (
        <Notice tone="positive">The adjusted bank and ledger balances agree at {formatDate(asOf)}.</Notice>
      ) : (
        <Notice tone="negative" title={`Difference of ${formatMYR(r.difference ?? 0)}`}>
          Check for statement lines not yet imported, lines matched to the wrong entry, and lines marked as excluded.
        </Notice>
      )}

      <Card>
        <CardHeader
          title={`Reconciliation at ${formatDate(asOf)}`}
          description={
            r.statementBalanceSource === "imported"
              ? `Statement balance from the running balance on the last imported line on or before ${formatDate(asOf)}${r.lastStatementLine && r.lastStatementLine !== asOf ? ` (${formatDate(r.lastStatementLine)})` : ""}.`
              : r.statementBalanceSource === "entered"
                ? "Statement balance entered by hand from the bank statement."
                : "Management reconciliation from the ERP ledger and the imported bank statement lines."
          }
        />
        <CardBody className="p-0">
          <Table>
            <tbody>
              {rows.map((x) => (
                <tr key={x.label} className={cn((x.kind === "total" || x.kind === "diff") && "font-semibold", x.kind === "heading" && "bg-fog/60")}>
                  <td>{x.label}</td>
                  <td className={cn("r num", x.kind === "diff" && x.amount !== null && x.amount !== 0 && "text-negative")}>
                    {x.amount === null ? <span className="text-mist">Not available</span> : formatMYR(x.amount)}
                  </td>
                </tr>
              ))}
            </tbody>
          </Table>
        </CardBody>
      </Card>

      {r.excludedLines > 0 && (
        <Notice tone="info">
          {r.excludedLines} statement line{r.excludedLines === 1 ? "" : "s"} totalling {formatMYR(r.excludedAmount)} {r.excludedLines === 1 ? "is" : "are"} marked as excluded (accounted for elsewhere) and {r.excludedLines === 1 ? "is" : "are"} not listed as reconciling items.
        </Notice>
      )}

      <LedgerItems title="Deposits in transit" description="Receipts in the ledger on or before the date that are not yet on the statement." items={r.deposits} total={r.depositsInTransit} />
      <LedgerItems title="Unpresented payments" description="Payments in the ledger on or before the date that are not yet on the statement." items={r.payments} total={r.unpresentedPayments} />

      <Card>
        <CardHeader
          title={`Statement items not yet in the ledger (${r.onlyOnStatement.length})`}
          description="Statement lines on or before the date that are unmatched, or matched to an entry dated after it. Book them on the bank account page."
          actions={<span className="num text-[14px] font-semibold">{formatMYR(r.notInLedger)}</span>}
        />
        <CardBody className="p-0">
          {r.onlyOnStatement.length === 0 ? (
            <EmptyState title="None" description="Every statement line up to this date is matched to the ledger." />
          ) : (
            <Table>
              <thead>
                <tr>
                  <th>Date</th>
                  <th>Description</th>
                  <th>Reference</th>
                  <th>Status</th>
                  <th className="r">Amount</th>
                </tr>
              </thead>
              <tbody>
                {r.onlyOnStatement.map((x) => (
                  <tr key={x.id}>
                    <td className="whitespace-nowrap">{formatDate(x.date)}</td>
                    <td>{x.description}</td>
                    <td>{x.reference ?? <span className="text-mist">—</span>}</td>
                    <td className="whitespace-nowrap text-[12.5px] text-graphite">
                      {x.status === "unmatched" ? "Unmatched" : `Matched to ${x.matchedEntryNo ?? "an entry"}${x.matchedEntryDate ? ` dated ${formatDate(x.matchedEntryDate)}` : ""}`}
                    </td>
                    <td className="r num">{formatMYR(x.amount)}</td>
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
