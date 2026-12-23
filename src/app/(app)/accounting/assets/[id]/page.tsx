import Link from "next/link";
import { notFound } from "next/navigation";
import { ActionButton } from "@/components/forms/action-button";
import { EntityForm } from "@/components/forms/entity-form";
import { Badge, Card, CardBody, CardHeader, DefinitionList, Notice, Stat, Table } from "@/components/ui";
import { can } from "@/lib/auth/rbac";
import { requireUser } from "@/lib/auth/session";
import { formatDate, localDate } from "@/lib/dates";
import { formatMYR, fromSen, toSen } from "@/lib/money";
import { bankAccountOptions } from "@/lib/services/accounting-queries";
import { finalPeriod, monthLabel } from "@/lib/services/fixed-assets";
import { assetDetail } from "@/lib/services/fixed-assets-queries";

export const metadata = { title: "Fixed asset" };

const FUNDING: Record<string, string> = {
  bank: "Paid from a bank account",
  supplier_invoice: "Supplier invoice",
  existing: "Already in the ledger before registration",
  opening: "Opening balance",
};

const EVENT: Record<string, string> = {
  acquisition: "Purchase",
  disposal: "Disposal",
  main: "Supplier invoice (whole entry)",
  "acquisition:reversal": "Purchase reversed",
  "main:reversal": "Supplier invoice voided",
};

export default async function AssetPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireUser("accounting.view");
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const a = await assetDetail(id);
  if (!a) notFound();
  const manage = can(user.role, "accounting.manage") && a.status === "active";
  const banks = manage ? await bankAccountOptions() : [];
  const depreciated = a.charges.length > 0;

  // The schedule summed by calendar year; the month-by-month list follows in a collapsible table.
  const years = new Map<string, { charge: number; accumulated: string; nbv: string; months: number; charged: number }>();
  for (const s of a.schedule) {
    const y = s.period.slice(0, 4);
    const cur = years.get(y) ?? { charge: 0, accumulated: s.accumulated, nbv: s.nbv, months: 0, charged: 0 };
    cur.charge += toSen(s.charge);
    cur.accumulated = s.accumulated;
    cur.nbv = s.nbv;
    cur.months += 1;
    if (s.charged) cur.charged += 1;
    years.set(y, cur);
  }

  return (
    <div className="space-y-6">
      <Link href="/accounting/assets" className="text-[12.5px] text-mist hover:text-ink">
        ← Fixed assets
      </Link>

      <Card>
        <CardHeader
          title={
            <span className="flex flex-wrap items-center gap-2">
              <span className="num">{a.assetNo}</span>
              <span>{a.name}</span>
              {a.status === "disposed" && <Badge tone="neutral">Disposed {formatDate(a.disposalDate)}</Badge>}
              {a.status === "cancelled" && <Badge tone="caution">Cancelled</Badge>}
            </span>
          }
          description={a.category}
          actions={
            manage && !depreciated ? (
              <ActionButton
                url={`/api/accounting/assets/${a.id}/cancel`}
                prompt={`Cancel the registration of ${a.assetNo}? Use this only for a registration made in error; any purchase entry it posted is reversed. Give a reason:`}
                size="sm"
                variant="ghost"
              >
                Cancel registration
              </ActionButton>
            ) : undefined
          }
        />
        <CardBody className="space-y-6">
          {a.status === "active" && (
            <div className="grid gap-6 sm:grid-cols-3">
              <Stat label="Cost" value={formatMYR(a.cost)} />
              <Stat label="Accumulated depreciation" value={formatMYR(a.accumulated)} sub={a.charges.length ? `Charged to ${monthLabel(a.charges[a.charges.length - 1].throughPeriod)}` : a.openingThrough ? `Before registration, to ${monthLabel(a.openingThrough)}` : "Nothing charged yet"} />
              <Stat label="Net book value" value={formatMYR(a.nbv)} />
            </div>
          )}
          <DefinitionList
            items={[
              { label: "Acquired", value: formatDate(a.acquisitionDate) },
              { label: "Paid for by", value: FUNDING[a.funding] ?? a.funding },
              { label: "Cost", value: formatMYR(a.cost) },
              { label: "Residual value", value: formatMYR(a.residualValue) },
              { label: "Useful life", value: `${a.usefulLifeMonths} months` },
              { label: "Depreciation", value: `${monthLabel(a.depreciationStart)} to ${monthLabel(finalPeriod(a))}, straight line` },
              ...(toSen(a.openingAccumulated) > 0 ? [{ label: "Charged before registration", value: `${formatMYR(a.openingAccumulated)} to ${a.openingThrough ? monthLabel(a.openingThrough) : "—"}` }] : []),
              ...(a.invoice
                ? [
                    {
                      label: "Supplier invoice",
                      value: (
                        <Link href={`/purchasing/invoices/${a.invoice.id}`} className="hover:underline">
                          {a.invoice.internalNo} ({a.invoice.supplierInvoiceNo})
                        </Link>
                      ),
                    },
                  ]
                : []),
              ...(a.bank ? [{ label: "Bank account", value: a.bank }] : []),
              { label: "Supplier", value: a.supplier },
              { label: "Serial no.", value: a.serialNo },
              { label: "Location", value: a.location },
              ...(a.status === "disposed"
                ? [
                    { label: "Disposed", value: formatDate(a.disposalDate) },
                    { label: "Proceeds", value: formatMYR(a.disposalProceeds) },
                  ]
                : []),
              ...(a.disposalNote ? [{ label: a.status === "cancelled" ? "Reason" : "Disposal note", value: a.disposalNote }] : []),
              ...(a.description ? [{ label: "Notes", value: a.description }] : []),
            ]}
          />
          {a.status !== "cancelled" && (
            <div className="border-t border-line pt-4">
              <h3 className="mb-2 text-[13px] font-semibold text-ink">For tax</h3>
              <DefinitionList
                items={[
                  { label: "Residual expenditure brought forward", value: a.taxResidualBf === null ? "None entered (bought in a year the ERP computes)" : formatMYR(a.taxResidualBf) },
                  { label: "Small value asset", value: a.taxSmallValue ? "Claimed in full in the year of purchase" : "No" },
                ]}
              />
              <Link href={`/accounting/year-end/tax/settings?asset=${a.id}#assets`} className="mt-2 inline-block text-[12.5px] font-semibold text-ink hover:underline">
                Capital allowances and tax values
              </Link>
            </div>
          )}
        </CardBody>
      </Card>

      <div className="grid gap-6 xl:grid-cols-3">
        <Card className="xl:col-span-2">
          <CardHeader
            title="Depreciation schedule"
            description={a.status === "disposed" ? "Charged through the month of disposal." : "Months already charged are marked; the rest are posted by the monthly run."}
          />
          <CardBody className="space-y-4 p-0">
            {a.schedule.length === 0 ? (
              <p className="p-5 text-[12.5px] text-mist">Nothing left to depreciate.</p>
            ) : (
              <>
                <Table>
                  <thead>
                    <tr>
                      <th>Year</th>
                      <th className="r">Charge</th>
                      <th className="r">Accumulated at year end</th>
                      <th className="r">Net book value</th>
                      <th>Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {[...years.entries()].map(([y, v]) => (
                      <tr key={y}>
                        <td className="num">
                          {y}
                          <div className="text-[11.5px] text-mist">
                            {v.months} month{v.months === 1 ? "" : "s"}
                          </div>
                        </td>
                        <td className="r num">{formatMYR(fromSen(v.charge))}</td>
                        <td className="r num">{formatMYR(v.accumulated)}</td>
                        <td className="r num">{formatMYR(v.nbv)}</td>
                        <td>{v.charged === v.months ? <Badge tone="positive">Charged</Badge> : v.charged > 0 ? <Badge tone="info">{v.charged} charged</Badge> : <Badge tone="neutral">To come</Badge>}</td>
                      </tr>
                    ))}
                  </tbody>
                </Table>
                <details className="px-5 pb-5">
                  <summary className="cursor-pointer text-[13px] font-medium text-ink">Month by month</summary>
                  <div className="mt-3">
                    <Table>
                      <thead>
                        <tr>
                          <th>Month</th>
                          <th className="r">Charge</th>
                          <th className="r">Accumulated</th>
                          <th className="r">Net book value</th>
                          <th aria-label="Status" />
                        </tr>
                      </thead>
                      <tbody>
                        {a.schedule.map((s) => (
                          <tr key={s.period} className={s.charged ? undefined : "text-graphite"}>
                            <td>{monthLabel(s.period)}</td>
                            <td className="r num">{formatMYR(s.charge)}</td>
                            <td className="r num">{formatMYR(s.accumulated)}</td>
                            <td className="r num">{formatMYR(s.nbv)}</td>
                            <td className="text-[11.5px] text-mist">{s.charged ? "Charged" : ""}</td>
                          </tr>
                        ))}
                      </tbody>
                    </Table>
                  </div>
                </details>
              </>
            )}
          </CardBody>
        </Card>

        <div className="space-y-6">
          <Card>
            <CardHeader title="Ledger entries" description="Purchase, disposal and catch-up postings for this asset. Monthly charges are in each run's combined entry." />
            <CardBody className="p-0">
              {a.entries.length === 0 ? (
                <p className="p-5 text-[12.5px] text-mist">{a.funding === "existing" ? "None: the cost was already in the ledger when the asset was registered." : "None yet."}</p>
              ) : (
                <Table>
                  <tbody>
                    {a.entries.map((e) => (
                      <tr key={e.id}>
                        <td>
                          <Link href={`/accounting/journal/${e.id}`} className="num font-semibold hover:underline">
                            {e.entry_no}
                          </Link>
                          <div className="text-[11.5px] text-mist">
                            {formatDate(e.entry_date)} · {EVENT[e.source_event] ?? e.source_event}
                          </div>
                        </td>
                        <td className="r num">{formatMYR(e.amount)}</td>
                      </tr>
                    ))}
                  </tbody>
                </Table>
              )}
            </CardBody>
          </Card>

          {manage && (
            <Card>
              <CardHeader
                title="Dispose of this asset"
                description="Sold, scrapped, written off or given away. Depreciation is charged to the end of the disposal month; cost and accumulated depreciation are removed and the difference from the proceeds posts to 4920 as a gain or loss."
              />
              <CardBody>
                <EntityForm
                  url={`/api/accounting/assets/${a.id}/dispose`}
                  submitLabel="Dispose and post"
                  columns={1}
                  initial={{ date: localDate(), bankAccountId: banks.length === 1 ? banks[0].value : "" }}
                  fields={[
                    { name: "date", label: "Disposal date", type: "date", required: true },
                    { name: "proceeds", label: "Proceeds (RM)", type: "money", hint: "Blank or nil for a scrapped or written-off asset" },
                    { name: "bankAccountId", label: "Proceeds received into", type: "select", options: banks, hint: "Leave blank if the buyer has not paid yet; the amount goes to other receivables (1310)" },
                    { name: "note", label: "Note", type: "textarea", placeholder: "Who bought it, or why it was written off" },
                  ]}
                />
              </CardBody>
            </Card>
          )}
          {a.status === "active" && depreciated && can(user.role, "accounting.manage") && (
            <Notice tone="info" title="Registered in error?">
              An asset that has been depreciated cannot be cancelled. Reverse the depreciation runs back to its first month, or dispose of it.
            </Notice>
          )}
        </div>
      </div>
    </div>
  );
}
