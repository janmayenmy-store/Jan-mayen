import Link from "next/link";
import { ActionButton } from "@/components/forms/action-button";
import { CsvUpload } from "@/components/forms/csv-upload";
import { EntityForm } from "@/components/forms/entity-form";
import { Badge, Button, Card, CardBody, CardHeader, EmptyState, Field, Input, Notice, Table } from "@/components/ui";
import { can } from "@/lib/auth/rbac";
import { requireUser } from "@/lib/auth/session";
import { addDays, formatDate, localDate } from "@/lib/dates";
import { formatMYR, fromSen } from "@/lib/money";
import { readParams, type SearchParams } from "@/lib/page";
import { label } from "@/lib/status";
import { latestRates, MAX_RATE_AGE_DAYS, previewRevaluation } from "@/lib/services/fx";
import { currenciesInUse, rateHistory, revaluationRuns } from "@/lib/services/fx-queries";
import { CURRENCIES } from "../../purchasing/orders/po-fields";

export const metadata = { title: "Exchange rates" };

const rateText = (n: number | string) => Number(n).toLocaleString("en-MY", { minimumFractionDigits: 4, maximumFractionDigits: 6 });

export default async function ExchangeRatesPage({ searchParams }: { searchParams: SearchParams }) {
  const user = await requireUser("accounting.view");
  const manage = can(user.role, "accounting.manage");
  const params = await readParams(searchParams);
  const today = localDate();
  // The last month that has ended, unless today is a month end.
  const lastEnded = addDays(`${today.slice(0, 7)}-01`, -1).slice(0, 7);
  const month = params.month && /^\d{4}-(0[1-9]|1[0-2])$/.test(params.month) ? params.month : lastEnded;

  const [latest, inUse, history, runs, preview] = await Promise.all([latestRates(today), currenciesInUse(), rateHistory({ limit: 120 }), revaluationRuns(), previewRevaluation(month)]);
  const currencies = [...new Set([...inUse.map((c) => c.currency), ...Object.keys(latest)])].sort();
  const staleBefore = addDays(today, -MAX_RATE_AGE_DAYS);
  const ended = preview.periodEnd <= today;
  const changing = preview.lines.filter((l) => l.payableChangeSen !== 0);

  return (
    <div className="space-y-6">
      <div className="grid gap-5 xl:grid-cols-[1.2fr_1fr] xl:items-start">
        <Card>
          <CardHeader
            title="Latest rates"
            description="Ringgit per 1 unit, as entered or imported. Nothing is fetched automatically: take rates from your bank or Bank Negara Malaysia's published rates and enter or import them here."
          />
          <CardBody className={currencies.length ? "p-0" : undefined}>
            {currencies.length === 0 ? (
              <p className="text-[12.5px] text-mist">No foreign currencies in use and no rates held. Everything is in MYR.</p>
            ) : (
              <Table>
                <thead>
                  <tr>
                    <th>Currency</th>
                    <th className="r">RM per unit</th>
                    <th>Dated</th>
                    <th className="r">Open documents</th>
                  </tr>
                </thead>
                <tbody>
                  {currencies.map((c) => {
                    const r = latest[c];
                    const open = inUse.find((x) => x.currency === c)?.open_documents ?? 0;
                    return (
                      <tr key={c}>
                        <td className="num font-semibold">{c}</td>
                        <td className="r num">{r ? rateText(r.rate) : <span className="text-mist">—</span>}</td>
                        <td>
                          {r ? (
                            <>
                              {formatDate(r.rateDate)}
                              {r.rateDate < staleBefore && (
                                <Badge tone="caution" className="ml-2">
                                  Over {MAX_RATE_AGE_DAYS} days old
                                </Badge>
                              )}
                            </>
                          ) : (
                            <Badge tone="caution">No rate</Badge>
                          )}
                        </td>
                        <td className="r num">{open || "—"}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </Table>
            )}
          </CardBody>
        </Card>

        {manage && (
          <div className="space-y-5">
            <Card>
              <CardHeader title="Enter a rate" description="A rate already held for that currency and date is replaced. New supplier documents prefill the latest rate; documents already posted keep theirs." />
              <CardBody>
                <EntityForm
                  url="/api/accounting/exchange-rates"
                  submitLabel="Save rate"
                  initial={{ rateDate: today, currency: currencies.length === 1 ? currencies[0] : "" }}
                  fields={[
                    { name: "currency", label: "Currency", type: "select", required: true, options: CURRENCIES.filter((c) => c !== "MYR").map((c) => ({ value: c, label: c })) },
                    { name: "rateDate", label: "Date", type: "date", required: true },
                    { name: "rate", label: "RM per 1 unit", type: "number", step: "0.000001", required: true, hint: "e.g. 4.4725 for USD; per 1 unit, not per 100" },
                    { name: "note", label: "Source", placeholder: "e.g. BNM 12:00 middle rate" },
                  ]}
                />
              </CardBody>
            </Card>
            <Card>
              <CardHeader
                title="Import rates"
                description="CSV with the columns currency, date (YYYY-MM-DD) and rate (RM per 1 unit). Every row is checked first; if any is wrong, nothing is saved."
              />
              <CardBody>
                <CsvUpload url="/api/accounting/exchange-rates/import" submitLabel="Import rates" maxBytes={2_000_000} />
                <pre className="num mt-3 rounded-[12px] bg-paper px-3 py-2 text-[11.5px] text-graphite">{"currency,date,rate\nUSD,2026-11-28,4.4725\nCNY,2026-11-28,0.6190"}</pre>
              </CardBody>
            </Card>
          </div>
        )}
      </div>

      <Card>
        <CardHeader
          title="Month-end revaluation"
          description="Restates foreign-currency supplier invoices and unused credit notes open at the month end at the closing rate. The change posts to 4930 Unrealised exchange gain/(loss) on the month end and reverses the next day, so the balance sheet shows payables at the closing rate while each document keeps the ringgit it was booked at."
        />
        <CardBody>
          <form method="get" className="mb-5 flex flex-wrap items-end gap-3">
            <Field label="Month">
              <Input type="month" name="month" defaultValue={month} max={today.slice(0, 7)} />
            </Field>
            <Button type="submit">Preview</Button>
          </form>

          {preview.existing && (
            <div className="mb-4">
              <Notice tone="positive" title={`${preview.label} is revalued (${preview.existing.runNo})`}>
                Cancel that run below to post it again, for example after correcting a closing rate.
              </Notice>
            </div>
          )}
          {!ended && (
            <div className="mb-4">
              <Notice tone="info">{preview.label} ends on {formatDate(preview.periodEnd)}. Revalue it on or after that date, once the closing rate is known.</Notice>
            </div>
          )}
          {preview.missing.length > 0 && (
            <div className="mb-4">
              <Notice tone="caution" title="Closing rate needed">
                {preview.missing.map((m) => `${m.currency}${m.latest ? ` (latest held: ${formatDate(m.latest.rateDate)})` : " (none held)"}`).join(", ")}. Enter a rate dated within {MAX_RATE_AGE_DAYS} days before {formatDate(preview.periodEnd)}.
              </Notice>
            </div>
          )}

          {preview.lines.length === 0 && preview.missing.length === 0 ? (
            <p className="text-[12.5px] text-mist">No foreign-currency payables were open at {formatDate(preview.periodEnd)}.</p>
          ) : preview.lines.length > 0 ? (
            <>
              <div className="overflow-x-auto rounded-[var(--radius-lg)] bg-paper px-2 py-1">
                <Table>
                  <thead>
                    <tr>
                      <th>Document</th>
                      <th>Supplier</th>
                      <th className="r">Open</th>
                      <th className="r">Booked rate</th>
                      <th className="r">Closing rate</th>
                      <th className="r">Booked</th>
                      <th className="r">At closing rate</th>
                      <th className="r">Payable change</th>
                    </tr>
                  </thead>
                  <tbody>
                    {preview.lines.map((l) => (
                      <tr key={`${l.kind}-${l.supplierInvoiceId ?? l.creditNoteId}`}>
                        <td>
                          <Link href={l.kind === "invoice" ? `/purchasing/invoices/${l.supplierInvoiceId}` : `/purchasing/credit-notes/${l.creditNoteId}`} className="hover:underline">
                            {l.documentNo}
                          </Link>
                          <div className="text-[11.5px] text-mist">{l.kind === "invoice" ? "Invoice" : "Unused credit note"}</div>
                        </td>
                        <td>{l.supplier}</td>
                        <td className="r num">
                          {l.currency} {l.openForeign.toLocaleString("en-MY", { minimumFractionDigits: 2 })}
                        </td>
                        <td className="r num">{rateText(l.bookedRate)}</td>
                        <td className="r num">
                          {rateText(l.closingRate)}
                          <div className="text-[11px] text-mist">{formatDate(l.rateDate)}</div>
                        </td>
                        <td className="r num">{formatMYR(fromSen(l.bookedSen))}</td>
                        <td className="r num">{formatMYR(fromSen(l.revaluedSen))}</td>
                        <td className={l.payableChangeSen > 0 ? "r num text-negative" : l.payableChangeSen < 0 ? "r num text-positive" : "r num text-mist"}>
                          {l.payableChangeSen ? `${l.payableChangeSen > 0 ? "+" : "−"}${formatMYR(fromSen(Math.abs(l.payableChangeSen)))}` : "—"}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </Table>
              </div>
              <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
                <p className="text-[13px]">
                  Net unrealised {preview.gainSen >= 0 ? "gain" : "loss"} at {formatDate(preview.periodEnd)}:{" "}
                  <span className={preview.gainSen >= 0 ? "num font-semibold text-positive" : "num font-semibold text-negative"}>{formatMYR(fromSen(Math.abs(preview.gainSen)))}</span>
                  <span className="text-mist">, reversed on {formatDate(preview.reversalDate)}</span>
                </p>
                {manage && ended && !preview.existing && preview.missing.length === 0 && changing.length > 0 && (
                  <ActionButton
                    url="/api/accounting/revaluations"
                    body={{ month }}
                    variant="primary"
                    confirm={`Post the ${preview.label} revaluation? ${changing.length} document${changing.length === 1 ? "" : "s"}, net unrealised ${preview.gainSen >= 0 ? "gain" : "loss"} ${formatMYR(fromSen(Math.abs(preview.gainSen)))} on ${preview.periodEnd}, reversed on ${preview.reversalDate}.`}
                  >
                    Post revaluation
                  </ActionButton>
                )}
              </div>
            </>
          ) : null}
        </CardBody>
      </Card>

      <Card>
        <CardHeader title="Revaluation runs" />
        <CardBody className={runs.length ? "p-0" : undefined}>
          {runs.length === 0 ? (
            <p className="text-[12.5px] text-mist">None yet.</p>
          ) : (
            <Table>
              <thead>
                <tr>
                  <th>Run</th>
                  <th>Month end</th>
                  <th className="r">Documents</th>
                  <th className="r">Unrealised</th>
                  <th>Entries</th>
                  <th>Status</th>
                  {manage && <th aria-label="Actions" />}
                </tr>
              </thead>
              <tbody>
                {runs.map((r) => {
                  const net = Number(r.net_myr);
                  return (
                    <tr key={r.id} className={r.status === "cancelled" ? "opacity-60" : undefined}>
                      <td>
                        <span className="num font-semibold">{r.run_no}</span>
                        {r.by && <div className="text-[11.5px] text-mist">by {r.by}</div>}
                      </td>
                      <td>{formatDate(r.period_end)}</td>
                      <td className="r num">{r.documents}</td>
                      <td className={net >= 0 ? "r num text-positive" : "r num text-negative"}>
                        {net >= 0 ? "Gain " : "Loss "}
                        {formatMYR(Math.abs(net))}
                      </td>
                      <td className="text-[12.5px]">
                        {r.main_id && (
                          <Link href={`/accounting/journal/${r.main_id}`} className="num hover:underline">
                            {r.main_no}
                          </Link>
                        )}
                        {r.reverse_id && (
                          <>
                            {" · "}
                            <Link href={`/accounting/journal/${r.reverse_id}`} className="num hover:underline">
                              {r.reverse_no}
                            </Link>
                            <span className="text-mist"> reversal {formatDate(r.reversal_date)}</span>
                          </>
                        )}
                      </td>
                      <td>
                        <Badge tone={r.status === "posted" ? "positive" : "neutral"}>{label(r.status)}</Badge>
                        {r.cancel_reason && <div className="mt-1 text-[11px] text-mist">{r.cancel_reason}</div>}
                      </td>
                      {manage && (
                        <td className="r">
                          {r.status === "posted" && (
                            <ActionButton url={`/api/accounting/revaluations/${r.id}/cancel`} size="sm" variant="ghost" prompt={`Cancel ${r.run_no}? Both its entries are reversed. Reason:`}>
                              Cancel
                            </ActionButton>
                          )}
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </Table>
          )}
        </CardBody>
      </Card>

      <Card>
        <CardHeader title="Rate history" description="The latest 120 rates held." />
        <CardBody className={history.length ? "p-0" : undefined}>
          {history.length === 0 ? (
            <EmptyState title="No rates yet" description="Enter or import a rate for each foreign currency your suppliers invoice in." />
          ) : (
            <Table>
              <thead>
                <tr>
                  <th>Date</th>
                  <th>Currency</th>
                  <th className="r">RM per unit</th>
                  <th>Source</th>
                  {manage && <th aria-label="Actions" />}
                </tr>
              </thead>
              <tbody>
                {history.map((r) => (
                  <tr key={r.id}>
                    <td>{formatDate(r.rate_date)}</td>
                    <td className="num font-semibold">{r.currency}</td>
                    <td className="r num">{rateText(r.rate)}</td>
                    <td className="text-[12.5px]">
                      {r.source === "import" ? "Imported" : "Entered"}
                      {r.by ? ` by ${r.by}` : ""}
                      {r.note && <div className="text-[11.5px] text-mist">{r.note}</div>}
                    </td>
                    {manage && (
                      <td className="r">
                        <ActionButton url={`/api/accounting/exchange-rates/${r.id}`} method="DELETE" size="sm" variant="ghost" confirm={`Delete the ${r.currency} rate for ${formatDate(r.rate_date)}? Posted documents keep the rate they were booked at.`}>
                          Delete
                        </ActionButton>
                      </td>
                    )}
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
