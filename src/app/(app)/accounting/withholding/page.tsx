import Link from "next/link";
import { ActionButton } from "@/components/forms/action-button";
import { RemittanceForm, WithholdingCodeForm } from "@/components/accounting/withholding-forms";
import { Badge, Card, CardBody, CardHeader, EmptyState, Notice, Stat, Table, buttonClass } from "@/components/ui";
import { can } from "@/lib/auth/rbac";
import { requireUser } from "@/lib/auth/session";
import { formatDate, formatDateTime, localDate } from "@/lib/dates";
import { formatMYR } from "@/lib/money";
import { listBankAccounts } from "@/lib/services/accounting-queries";
import { BASE_LABELS, listRemittances, listWithholdingCodes, WHT_PRESETS, withholdingOutstanding } from "@/lib/services/withholding-tax";

export const metadata = { title: "Withholding tax" };

export default async function WithholdingPage() {
  const user = await requireUser("accounting.view");
  const manage = can(user.role, "accounting.manage");
  const confirm = can(user.role, "accounting.lock");
  const today = localDate();
  const [codes, open, remittances, banks] = await Promise.all([listWithholdingCodes(), withholdingOutstanding(today), listRemittances(), manage ? listBankAccounts() : Promise.resolve([])]);
  const owed = open.reduce((a, l) => a + Number(l.amountMyr), 0);
  const overdue = open.filter((l) => l.overdue).reduce((a, l) => a + Number(l.amountMyr), 0);
  const nextDue = open.find((l) => !l.overdue)?.dueOn ?? null;

  return (
    <div className="space-y-5">
      <Notice tone="info" title="How withholding tax works here">
        Enter withholding tax on a draft supplier invoice. When the invoice is posted the tax is deducted from what the supplier is owed and recorded in 2390 Withholding Tax Payable, due to LHDN one month after the invoice date (the date the amount is credited to the supplier). Pay it to LHDN in e-WHT (MyTax), then record the payment here. Rates come only from the codes below, which a Finance Manager confirms with their source.
      </Notice>

      <div className="grid gap-4 md:grid-cols-3">
        <Card>
          <CardBody>
            <Stat label="Owed to LHDN" value={formatMYR(owed)} sub={`${open.length} item${open.length === 1 ? "" : "s"}`} />
          </CardBody>
        </Card>
        <Card>
          <CardBody>
            <Stat label="Past LHDN's deadline" value={formatMYR(overdue)} sub={overdue ? "LHDN adds 10% of the late amount" : "None"} />
          </CardBody>
        </Card>
        <Card>
          <CardBody>
            <Stat label="Next deadline" value={nextDue ? formatDate(nextDue) : "—"} />
          </CardBody>
        </Card>
      </div>

      <Card>
        <CardHeader
          title="Owed to LHDN"
          description="Tax withheld on posted supplier invoices and not yet paid to LHDN, by form."
          actions={
            open.length > 0 && (
              <div className="flex gap-2">
                <a className={buttonClass("secondary", "sm")} href="/api/accounting/withholding/export?format=xlsx">
                  Excel
                </a>
                <a className={buttonClass("secondary", "sm")} href="/api/accounting/withholding/export?format=pdf">
                  PDF
                </a>
              </div>
            )
          }
        />
        <CardBody className="p-0">
          {open.length === 0 ? (
            <EmptyState title="Nothing owed" description="Withholding tax appears here when a supplier invoice that carries it is posted." />
          ) : (
            <Table>
              <thead>
                <tr>
                  <th>Form</th>
                  <th>Code</th>
                  <th>Payee</th>
                  <th>Invoice</th>
                  <th>Credited</th>
                  <th>Due</th>
                  <th className="text-right">Amount subject to tax</th>
                  <th className="text-right">Rate</th>
                  <th className="text-right">Tax withheld</th>
                </tr>
              </thead>
              <tbody>
                {open.map((l) => (
                  <tr key={l.id}>
                    <td>{l.form}</td>
                    <td>
                      {l.code}
                      {l.rateNote && <div className="text-[12px] text-mist">{l.rateNote}</div>}
                    </td>
                    <td>
                      {l.supplier}
                      <div className="text-[12px] text-mist">{[l.country, l.supplierTin ? `TIN ${l.supplierTin}` : "No TIN recorded"].filter(Boolean).join(" · ")}</div>
                    </td>
                    <td>
                      <Link href={`/purchasing/invoices/${l.invoiceId}`} className="font-semibold hover:underline">
                        {l.internalNo}
                      </Link>
                      <div className="text-[12px] text-mist">{l.supplierInvoiceNo}</div>
                    </td>
                    <td>{formatDate(l.creditedOn)}</td>
                    <td>{l.overdue ? <Badge tone="negative">{formatDate(l.dueOn)} · late</Badge> : formatDate(l.dueOn)}</td>
                    <td className="text-right">{formatMYR(l.baseMyr)}</td>
                    <td className="text-right">{Number(l.ratePct)}%</td>
                    <td className="text-right font-semibold">{formatMYR(l.amountMyr)}</td>
                  </tr>
                ))}
              </tbody>
            </Table>
          )}
        </CardBody>
      </Card>

      {manage && open.length > 0 && (
        <Card>
          <CardHeader title="Record a payment to LHDN" description="One form at a time, as e-WHT takes them. Posts Dr 2390 Withholding Tax Payable, Cr the bank account." />
          <CardBody>
            <RemittanceForm
              today={today}
              banks={banks.map((b) => ({ id: b.id, name: b.name }))}
              items={open.map((l) => ({ id: l.id, form: l.form, code: l.code, supplier: l.supplier, invoice: l.internalNo, amountMyr: l.amountMyr, dueOn: l.dueOn, overdue: l.overdue }))}
            />
          </CardBody>
        </Card>
      )}

      <Card>
        <CardHeader title="Payments to LHDN" />
        <CardBody className="p-0">
          {remittances.length === 0 ? (
            <EmptyState title="None recorded yet" />
          ) : (
            <Table>
              <thead>
                <tr>
                  <th>No.</th>
                  <th>Form</th>
                  <th>Paid</th>
                  <th>From</th>
                  <th>LHDN reference</th>
                  <th className="text-right">Items</th>
                  <th className="text-right">Amount</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {remittances.map(({ r, bank, items }) => (
                  <tr key={r.id}>
                    <td className="font-semibold">
                      {r.remittanceNo} {r.status === "void" && <Badge tone="negative">Void</Badge>}
                      {r.voidReason && <div className="text-[12px] text-mist">{r.voidReason}</div>}
                    </td>
                    <td>{r.form}</td>
                    <td>{formatDate(r.paymentDate)}</td>
                    <td>{bank}</td>
                    <td>{r.reference ?? "—"}</td>
                    <td className="text-right">{r.status === "void" ? "—" : items}</td>
                    <td className="text-right">{formatMYR(r.amountMyr)}</td>
                    <td className="text-right">
                      <div className="flex justify-end gap-2">
                        {r.status === "posted" && (
                          <a className={buttonClass("ghost", "sm")} href={`/api/accounting/withholding/export?format=xlsx&remittanceId=${r.id}`}>
                            Details
                          </a>
                        )}
                        {manage && r.status === "posted" && (
                          <ActionButton url={`/api/accounting/withholding/remittances/${r.id}/void`} size="sm" variant="ghost" prompt="Reason for voiding this payment to LHDN:">
                            Void
                          </ActionButton>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </Table>
          )}
        </CardBody>
      </Card>

      <Card>
        <CardHeader title="Withholding tax codes" description="Each rate, with the section of the Income Tax Act 1967, the form, and where it was confirmed. A lower treaty rate for one supplier is entered on the invoice, with the reason." />
        <CardBody className="p-0">
          {codes.length === 0 ? (
            <EmptyState title="No codes yet" description={confirm ? "Add the codes your business needs below, starting from a preset." : "A Finance Manager adds the codes the business needs."} />
          ) : (
            <Table>
              <thead>
                <tr>
                  <th>Code</th>
                  <th>Payment</th>
                  <th>Section</th>
                  <th className="text-right">Rate</th>
                  <th>Applies to</th>
                  <th>Form</th>
                  <th>Confirmed</th>
                </tr>
              </thead>
              <tbody>
                {codes.map(({ c, confirmedByName }) => (
                  <tr key={c.id} className={c.active ? undefined : "opacity-60"}>
                    <td className="whitespace-nowrap font-semibold">
                      {c.code} {!c.active && <Badge>Not in use</Badge>}
                    </td>
                    <td>
                      {c.label}
                      <div className="max-w-md text-[12px] text-mist">{c.source}</div>
                    </td>
                    <td>{c.section}</td>
                    <td className="text-right">{Number(c.ratePct)}%</td>
                    <td>{BASE_LABELS[c.base]}</td>
                    <td>{c.form}</td>
                    <td>
                      {confirmedByName ?? "—"}
                      <div className="text-[12px] text-mist">{formatDateTime(c.confirmedAt)}</div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </Table>
          )}
        </CardBody>
      </Card>

      {confirm && (
        <Card>
          <CardHeader title="Add or change a code" description="Saving records you as having confirmed the rate, form and source. Invoices already entered keep the rate they were entered with." />
          <CardBody>
            <WithholdingCodeForm presets={WHT_PRESETS} codes={codes.map(({ c }) => ({ id: c.id, code: c.code, label: c.label, section: c.section, ratePct: Number(c.ratePct), base: c.base, form: c.form, source: c.source, active: c.active }))} />
          </CardBody>
        </Card>
      )}
    </div>
  );
}
