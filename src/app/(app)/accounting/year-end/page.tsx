import Link from "next/link";
import { ActionButton } from "@/components/forms/action-button";
import { ExportLinks } from "@/components/export-links";
import { Badge, Card, CardBody, CardHeader, DefinitionList, EmptyState, LinkButton, Notice, Stat, Table } from "@/components/ui";
import { can } from "@/lib/auth/rbac";
import { requireUser } from "@/lib/auth/session";
import { cn } from "@/lib/cn";
import { formatDate, formatDateTime, formatPeriod } from "@/lib/dates";
import { formatMYR } from "@/lib/money";
import { readParams, type SearchParams } from "@/lib/page";
import { RE_STATUS_LABEL, retainedEarningsByYear } from "@/lib/services/equity-reports";
import { yearEndStatus, type CloseCheck } from "@/lib/services/year-end";

export const metadata = { title: "Year-end close" };

const pct = (bps: number) => `${(bps / 100).toFixed(2).replace(/\.?0+$/, "")}%`;
const STATUS_TONE = { closed: "positive", open: "caution", current: "neutral" } as const;

function CheckRow({ c }: { c: CloseCheck }) {
  const tone = c.ok ? "positive" : c.level === "block" ? "negative" : "caution";
  const text = c.ok ? "OK" : c.level === "block" ? "Must fix" : "Check";
  return (
    <li className="flex items-start gap-3 py-2.5">
      <Badge tone={tone} className="mt-0.5 w-[68px] justify-center">
        {text}
      </Badge>
      <span className="text-[13px] text-graphite">
        {c.message}
        {!c.ok && c.href && (
          <>
            {" "}
            <Link href={c.href} className="font-semibold text-ink hover:underline">
              Open
            </Link>
          </>
        )}
      </span>
    </li>
  );
}

export default async function YearEndPage({ searchParams }: { searchParams: SearchParams }) {
  const user = await requireUser("accounting.view");
  const params = await readParams(searchParams);
  const years = await retainedEarningsByYear();
  if (!years.length) {
    return (
      <Card>
        <CardBody>
          <EmptyState title="Nothing to close yet" description="Financial years appear here once entries are posted to the ledger." />
        </CardBody>
      </Card>
    );
  }
  // Default: the earliest year that has ended and is not closed; otherwise the latest year.
  const fallback = years.find((y) => y.status === "open") ?? years[years.length - 1];
  const selected = years.find((y) => y.year.end === params.year) ?? fallback;
  const st = await yearEndStatus(selected.year.end);
  const mayClose = can(user.role, "accounting.lock");
  const mayReopen = can(user.role, "accounting.reopen_year");
  const blocking = st.checks.filter((c) => c.level === "block" && !c.ok);
  const allocation = st.close
    ? st.close.allocations.map((a) => ({ name: a.name, bps: a.profitShareBps, amount: Number(a.amount) }))
    : st.allocation.map((a) => ({ name: a.name, bps: a.profitShareBps, amount: a.amountSen / 100 }));
  const reopened = st.history.filter((h) => h.reopenedAt);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="max-w-3xl text-[13px] text-graphite">
          Closing a year allocates its profit (or loss) to the partners&rsquo; current accounts by their profit-sharing ratios, then locks the period to the year end. Reopening reverses the allocation; only a Director or the
          Super Administrator can reopen.
        </p>
        <div className="flex flex-wrap gap-2">
          <LinkButton href="/accounting/year-end/partners">Partners and ratios</LinkButton>
          <LinkButton href="/accounting/equity">Changes in equity</LinkButton>
          <LinkButton href={`/accounting/year-end/tax?yearEnd=${selected.year.end}`}>Tax computation</LinkButton>
        </div>
      </div>

      <Card>
        <CardHeader title="Financial years" description="Profit stays in retained earnings until the year is closed." />
        <CardBody className="p-0">
          <Table>
            <thead>
              <tr>
                <th>Financial year</th>
                <th className="r">Profit (loss)</th>
                <th className="r">Allocated to partners</th>
                <th className="r">Retained, carried forward</th>
                <th>Status</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {years
                .slice()
                .reverse()
                .map((y) => (
                  <tr key={y.year.end} className={cn(y.year.end === selected.year.end && "bg-paper")}>
                    <td>{formatPeriod(y.year)}</td>
                    <td className="r num">{formatMYR(y.profit / 100)}</td>
                    <td className="r num">{y.allocated ? formatMYR(y.allocated / 100) : <span className="text-mist">—</span>}</td>
                    <td className="r num">{formatMYR(y.carriedForward / 100)}</td>
                    <td>
                      <Badge tone={STATUS_TONE[y.status]}>{RE_STATUS_LABEL[y.status]}</Badge>
                    </td>
                    <td className="r">
                      {y.year.end !== selected.year.end && (
                        <Link href={`/accounting/year-end?year=${y.year.end}`} className="text-[12.5px] font-semibold text-ink hover:underline">
                          Review
                        </Link>
                      )}
                    </td>
                  </tr>
                ))}
            </tbody>
          </Table>
        </CardBody>
      </Card>

      <div className="grid gap-5 xl:grid-cols-[1.1fr_1fr] xl:items-start">
        <Card>
          <CardHeader
            title={`Year ended ${formatDate(st.year.end)}`}
            description={formatPeriod(st.year)}
            actions={<ExportLinks href={`/api/accounting/year-end/pack?yearEnd=${st.year.end}`} formats={["xlsx", "pdf"]} label="Year-end pack" />}
          />
          <CardBody className="space-y-5">
            <div className="grid gap-3 sm:grid-cols-3">
              <Stat label={st.profitSen >= 0 ? "Profit for the year" : "Loss for the year"} value={formatMYR(st.profitSen / 100)} />
              <Stat label="Period locked to" value={st.lockDate ? formatDate(st.lockDate) : "Not locked"} />
              <Stat label="Status" value={st.close ? "Closed" : selected.status === "current" ? "Current year" : "Open"} />
            </div>

            {allocation.length > 0 ? (
              <div>
                <h3 className="mb-2 text-[13px] font-semibold text-ink">{st.close ? "Allocated to the partners' current accounts" : "Allocation on closing"}</h3>
                <Table>
                  <thead>
                    <tr>
                      <th>Partner</th>
                      <th className="r">Share</th>
                      <th className="r">Amount</th>
                    </tr>
                  </thead>
                  <tbody>
                    {allocation.map((a) => (
                      <tr key={a.name}>
                        <td>{a.name}</td>
                        <td className="r num">{pct(a.bps)}</td>
                        <td className="r num">{formatMYR(a.amount)}</td>
                      </tr>
                    ))}
                  </tbody>
                </Table>
                {!st.close && <p className="mt-2 text-[11.5px] text-mist">Each share is rounded down to the sen; the remainder goes to the partner with the largest share.</p>}
              </div>
            ) : (
              !st.close && <Notice tone="caution">The allocation shows here once the active partners&rsquo; shares add up to 100%.</Notice>
            )}

            {st.close ? (
              <>
                <DefinitionList
                  items={[
                    { label: "Closed by", value: `${st.close.closedBy ?? "—"}, ${formatDateTime(st.close.closedAt)}` },
                    {
                      label: "Allocation entry",
                      value: st.close.journalEntryId ? (
                        <Link href={`/accounting/journal/${st.close.journalEntryId}`} className="num font-semibold hover:underline">
                          {st.close.entryNo}
                        </Link>
                      ) : (
                        "None (no profit or loss)"
                      ),
                    },
                    { label: "Lock before the close", value: st.close.previousLockDate ? formatDate(st.close.previousLockDate) : "Not locked" },
                  ]}
                />
                {mayReopen && st.canReopen && (
                  <ActionButton
                    url={`/api/accounting/year-end/${st.close.id}/reopen`}
                    variant="danger"
                    confirm={`Reopen the year ended ${formatDate(st.year.end)}? The profit allocation is reversed and the period lock moves back to ${st.close.previousLockDate ? formatDate(st.close.previousLockDate) : "no lock"}, so postings into the year are allowed again until it is closed.`}
                    prompt="Why is the year being reopened? (kept with the close record and in the audit log)"
                  >
                    Reopen the year
                  </ActionButton>
                )}
                {!st.canReopen && <p className="text-[11.5px] text-mist">Only the latest closed year can be reopened.</p>}
              </>
            ) : mayClose ? (
              st.canClose ? (
                <ActionButton
                  url="/api/accounting/year-end"
                  body={{ yearEnd: st.year.end }}
                  variant="primary"
                  confirm={`Close the year ended ${formatDate(st.year.end)}? ${st.profitSen === 0 ? "There is no profit to allocate." : `${formatMYR(Math.abs(st.profitSen) / 100)} of ${st.profitSen > 0 ? "profit" : "loss"} is allocated to the partners' current accounts.`} The period is then locked to ${formatDate(st.year.end)}.`}
                >
                  Close the year
                </ActionButton>
              ) : (
                <p className="text-[12.5px] text-graphite">Fix the {blocking.length === 1 ? "item" : `${blocking.length} items`} marked &ldquo;Must fix&rdquo; to close this year.</p>
              )
            ) : (
              <p className="text-[12.5px] text-mist">A Finance Manager, a Director or the Super Administrator closes the year.</p>
            )}
          </CardBody>
        </Card>

        {st.close ? (
          <Card>
            <CardHeader title="The year is closed" />
            <CardBody className="space-y-2 text-[13px] text-graphite">
              <p>Nothing more can be posted into the year: the period is locked to its end, and the lock cannot be moved back while the year is closed.</p>
              <p>
                To correct the year, a Director or the Super Administrator reopens it (latest closed year first). That reverses the allocation and moves the lock back; close the year again once the corrections are posted.
              </p>
            </CardBody>
          </Card>
        ) : (
        <Card>
          <CardHeader title="Before closing" description="Items marked “Must fix” stop the close. Items marked “Check” are worth a look, but do not." />
          <CardBody>
            <ul className="divide-y divide-line">
              {st.checks
                .slice()
                .sort((a, b) => Number(a.ok) - Number(b.ok) || (a.level === "block" ? 0 : 1) - (b.level === "block" ? 0 : 1))
                .map((c) => (
                  <CheckRow key={c.key} c={c} />
                ))}
            </ul>
          </CardBody>
        </Card>
        )}
      </div>

      {reopened.length > 0 && (
        <Card>
          <CardHeader title="Earlier closes of this year" description="Closes that were reopened. The records are kept and cannot be changed." />
          <CardBody className="p-0">
            <Table>
              <thead>
                <tr>
                  <th>Closed</th>
                  <th className="r">Profit (loss)</th>
                  <th>Entry</th>
                  <th>Reopened</th>
                  <th>Reason</th>
                  <th>Reversal</th>
                </tr>
              </thead>
              <tbody>
                {reopened.map((h) => (
                  <tr key={h.id}>
                    <td>
                      {formatDateTime(h.closedAt)}
                      <span className="block text-[11.5px] text-mist">{h.closedBy}</span>
                    </td>
                    <td className="r num">{formatMYR(h.profit)}</td>
                    <td className="num">{h.journalEntryId ? <Link href={`/accounting/journal/${h.journalEntryId}`}>{h.entryNo}</Link> : "—"}</td>
                    <td>
                      {formatDateTime(h.reopenedAt)}
                      <span className="block text-[11.5px] text-mist">{h.reopenedBy}</span>
                    </td>
                    <td className="max-w-[320px] text-[12.5px]">{h.reopenReason}</td>
                    <td className="num">{h.reversalEntryId ? <Link href={`/accounting/journal/${h.reversalEntryId}`}>{h.reversalEntryNo}</Link> : "—"}</td>
                  </tr>
                ))}
              </tbody>
            </Table>
          </CardBody>
        </Card>
      )}
    </div>
  );
}
