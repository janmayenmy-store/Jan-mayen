import Link from "next/link";
import { notFound } from "next/navigation";
import { EinvoiceDraftForm } from "@/components/accounting/einvoice-draft-form";
import { ActionButton } from "@/components/forms/action-button";
import { Badge, buttonClass, Card, CardBody, CardHeader, DefinitionList, EmptyState, Notice, Table } from "@/components/ui";
import { can } from "@/lib/auth/rbac";
import { requireUser } from "@/lib/auth/session";
import { formatDate, formatDateTime } from "@/lib/dates";
import { codeName, codeOptions, GENERAL_TINS, ID_TYPE_LABELS, type IdType } from "@/lib/einvoice/codes";
import type { EinvoiceParty } from "@/lib/einvoice/model";
import { formatMoney } from "@/lib/money";
import { getEinvoice } from "@/lib/services/einvoices";
import { STATUS_LABEL, STATUS_TONE } from "../status";

export const metadata = { title: "e-Invoice" };

const sen = (v: number, currency: string) => formatMoney(v / 100, currency);

function sourceLink(sourceType: string, sourceId: string | null) {
  if (!sourceId) return null;
  switch (sourceType) {
    case "month":
    case "refund_month":
      return <span>Shopify orders, {sourceId}</span>;
    case "order":
      return <Link href={`/orders/${sourceId}`} className="hover:underline">Shopify order</Link>;
    case "refund":
      return <span>Shopify refund</span>;
    case "supplier_invoice":
      return <Link href={`/purchasing/invoices/${sourceId}`} className="hover:underline">Supplier invoice</Link>;
    case "supplier_credit_note":
      return <Link href={`/purchasing/credit-notes/${sourceId}`} className="hover:underline">Supplier credit note</Link>;
  }
  return null;
}

function Party({ title, p, masked }: { title: string; p: EinvoiceParty; masked: boolean }) {
  const hide = (v: string) => (masked && v && v !== "NA" ? "Hidden (needs access to customer details)" : v || <span className="text-caution">Missing</span>);
  const a = p.address;
  return (
    <Card>
      <CardHeader title={title} description={GENERAL_TINS.has(p.tin) ? "General TIN issued by LHDN for this kind of party" : undefined} />
      <CardBody>
        <DefinitionList
          items={[
            { label: "Name", value: p.name || <span className="text-caution">Missing</span> },
            { label: "TIN", value: p.tin || <span className="text-caution">Missing</span> },
            { label: ID_TYPE_LABELS[p.idType as IdType] ?? p.idType, value: hide(p.idNumber) },
            { label: "SST no.", value: p.sstNo },
            ...(p.msicCode ? [{ label: "MSIC", value: `${p.msicCode} ${codeName("msic", p.msicCode) ?? ""}` }] : []),
            { label: "Address", value: masked ? hide([a.line0, a.city].join(" ")) : [a.line0, a.line1, a.line2, [a.postcode, a.city].filter(Boolean).join(" "), a.state && `${a.state} ${codeName("states", a.state) ?? ""}`, a.country].filter(Boolean).join(", ") || <span className="text-caution">Missing</span> },
            { label: "Phone", value: hide(p.phone) },
            { label: "Email", value: hide(p.email) || "—" },
          ]}
        />
      </CardBody>
    </Card>
  );
}

export default async function EinvoicePage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireUser("accounting.view");
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const e = await getEinvoice(id);
  if (!e) notFound();
  const { row, doc, totals, issues } = e;
  const manage = can(user.role, "accounting.manage");
  const pii = can(user.role, "customers.pii");
  const editable = manage && ["draft", "ready", "invalid"].includes(row.status) && !!doc;
  const errors = issues.filter((i) => i.level === "error");
  const warnings = issues.filter((i) => i.level === "warning");
  const currency = doc?.currency ?? row.currency;
  // A customer's identity and contact details are personal data: shown only to roles that see customer details.
  const maskBuyer = !pii && row.sourceType === "order";

  return (
    <div className="space-y-6">
      <Link href="/accounting/einvoices" className="text-[12.5px] text-mist hover:text-ink">
        ← e-Invoices
      </Link>

      <Card>
        <CardHeader
          title={
            <span className="flex flex-wrap items-center gap-2">
              {row.codeNumber ?? row.id.slice(0, 8)}
              <Badge tone={STATUS_TONE[row.status]}>{STATUS_LABEL[row.status]}</Badge>
              {row.isConsolidated && <Badge>Consolidated</Badge>}
              {row.environment && <Badge tone={row.environment === "production" ? "dark" : "neutral"}>{row.environment}</Badge>}
            </span>
          }
          description={`${e.kindLabel}${doc ? ` · version ${doc.version}` : ""}`}
          actions={
            <div className="flex flex-wrap gap-2">
              <a className={buttonClass("secondary", "sm")} href={`/api/accounting/einvoices/${row.id}?format=ubl`}>
                {row.submittedDocument ? "Submitted document" : "Preview document"}
              </a>
              <a className={buttonClass("ghost", "sm")} href={`/api/accounting/einvoices/${row.id}?format=json`}>
                ERP record
              </a>
              {editable && (
                <ActionButton url={`/api/accounting/einvoices/${row.id}/prepare`} size="sm">
                  Prepare again
                </ActionButton>
              )}
              {manage && ["draft", "ready"].includes(row.status) && !row.submittedDocument && (
                <ActionButton url={`/api/accounting/einvoices/${row.id}`} method="DELETE" size="sm" variant="danger" confirm="Discard this draft? It can be prepared again from its source." redirectTo="/accounting/einvoices">
                  Discard
                </ActionButton>
              )}
            </div>
          }
        />
        <CardBody>
          <div className="grid gap-6 lg:grid-cols-3">
            <DefinitionList
              items={[
                { label: "Source", value: sourceLink(row.sourceType, row.sourceId) ?? "—" },
                ...(doc?.billingPeriod ? [{ label: "Billing period", value: `${formatDate(doc.billingPeriod.start)} – ${formatDate(doc.billingPeriod.end)} (${doc.billingPeriod.frequency})` }] : []),
                ...(doc?.billReference ? [{ label: "Reference", value: doc.billReference }] : []),
                { label: "Currency", value: doc?.exchangeRate ? `${currency} at ${doc.exchangeRate} MYR` : currency },
              ]}
            />
            <DefinitionList
              items={[
                { label: "LHDN UUID", value: row.externalUuid ?? "Not submitted" },
                ...(row.submissionUid ? [{ label: "Submission", value: row.submissionUid }] : []),
                ...(row.issuedAt ? [{ label: "Issued", value: formatDateTime(row.issuedAt) }] : []),
                ...(row.validatedAt ? [{ label: "Validated", value: formatDateTime(row.validatedAt) }] : []),
                ...(row.cancelledAt ? [{ label: "Cancelled", value: `${formatDateTime(row.cancelledAt)}${row.statusReason ? ` · ${row.statusReason}` : ""}` }] : []),
              ]}
            />
            <DefinitionList
              items={[
                ...(e.original ? [{ label: "Original e-Invoice", value: <Link href={`/accounting/einvoices/${e.original.id}`} className="hover:underline">{e.original.codeNumber} ({STATUS_LABEL[e.original.status]})</Link> }] : []),
                ...(doc?.references.length ? [{ label: "Refers to", value: doc.references.map((r) => r.codeNumber).join(", ") }] : []),
                ...(e.notes.length
                  ? [{ label: "Notes against it", value: e.notes.map((n) => <Link key={n.id} href={`/accounting/einvoices/${n.id}`} className="mr-2 hover:underline">{n.codeNumber}</Link>) }]
                  : []),
                { label: "Updated", value: formatDateTime(row.updatedAt) },
              ]}
            />
          </div>
        </CardBody>
      </Card>

      {!doc && (
        <Notice tone="caution" title="Prepared in the earlier format">
          This document was prepared before the MyInvois format was added. Prepare it again from its source.
        </Notice>
      )}

      {(errors.length > 0 || warnings.length > 0) && (
        <Card>
          <CardHeader title={errors.length ? `${errors.length} to fix before submission` : "Notes"} description="Checked against LHDN's published e-Invoice rules when the document was prepared or last saved." />
          <CardBody>
            <ul className="space-y-2 text-[13px]">
              {errors.map((i, n) => (
                <li key={`e${n}`} className="flex gap-2">
                  <Badge tone="negative">Error</Badge>
                  <span>
                    <span className="text-mist">{i.field}:</span> {i.message}
                  </span>
                </li>
              ))}
              {warnings.map((i, n) => (
                <li key={`w${n}`} className="flex gap-2">
                  <Badge tone="caution">Note</Badge>
                  <span>
                    <span className="text-mist">{i.field}:</span> {i.message}
                  </span>
                </li>
              ))}
            </ul>
          </CardBody>
        </Card>
      )}

      {doc && (
        <div className="grid gap-6 lg:grid-cols-2">
          <Party title={e.selfBilled ? "Supplier (the seller, self-billed)" : "Supplier (JAN MAYEN)"} p={doc.supplier} masked={false} />
          <Party title={e.selfBilled ? "Buyer (JAN MAYEN)" : "Buyer"} p={doc.buyer} masked={maskBuyer} />
        </div>
      )}

      {doc && totals && (
        <Card>
          <CardHeader title={`Lines (${doc.lines.length})`} description="Amounts are those in the books. To change one, correct its source and prepare the document again." />
          <CardBody className="p-0">
            {doc.lines.length === 0 ? (
              <EmptyState title="No lines" />
            ) : (
              <Table>
                <thead>
                  <tr>
                    <th>#</th>
                    <th>Description</th>
                    <th>Class.</th>
                    <th className="r">Qty</th>
                    <th className="r">Unit price</th>
                    <th className="r">Discount</th>
                    <th className="r">Excl. tax</th>
                    <th>Tax</th>
                    <th className="r">Tax amount</th>
                  </tr>
                </thead>
                <tbody>
                  {doc.lines.map((l, i) => (
                    <tr key={i}>
                      <td className="num text-mist">{i + 1}</td>
                      <td>{l.description}</td>
                      <td className="num">{l.classifications.join(", ")}</td>
                      <td className="r num">{l.quantity}</td>
                      <td className="r num">{l.unitPrice}</td>
                      <td className="r num">{l.discountSen ? sen(l.discountSen, currency) : "—"}</td>
                      <td className="r num">{sen(l.totalExcludingTaxSen, currency)}</td>
                      <td>
                        {l.taxType ? `${l.taxType} ${codeName("taxTypes", l.taxType) ?? ""}` : <span className="text-negative">Not chosen</span>}
                        {l.taxRatePct !== null && l.taxSen > 0 && <span className="text-mist"> · {l.taxRatePct}%</span>}
                      </td>
                      <td className="r num">{sen(l.taxSen, currency)}</td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr>
                    <td colSpan={6} className="r">
                      Total excluding tax
                    </td>
                    <td className="r num">{sen(totals.excludingTaxSen, currency)}</td>
                    <td className="r">Tax</td>
                    <td className="r num">{sen(totals.taxSen, currency)}</td>
                  </tr>
                  <tr>
                    <td colSpan={8} className="r font-semibold">
                      Payable
                    </td>
                    <td className="r num font-semibold">{sen(totals.payableSen, currency)}</td>
                  </tr>
                </tfoot>
              </Table>
            )}
          </CardBody>
        </Card>
      )}

      {editable && doc && (
        <Card>
          <CardHeader title="Complete the draft" description="Choose what the ERP cannot know from the records. Saving checks the document again." />
          <CardBody>
            <EinvoiceDraftForm
              url={`/api/accounting/einvoices/${row.id}`}
              lines={doc.lines.map((l, i) => ({
                index: i,
                description: l.description,
                classification: l.classifications[0] ?? "",
                taxType: l.taxType,
                taxRatePct: l.taxRatePct,
                exemptionReason: l.exemptionReason,
                taxed: l.taxSen > 0,
              }))}
              currency={currency}
              exchangeRate={doc.exchangeRate}
              customsImportRef={doc.customsImportRef}
              paymentMode={doc.paymentMode}
              showCustoms={e.selfBilled}
              classifications={codeOptions("classifications")}
              taxTypes={codeOptions("taxTypes")}
              paymentModes={codeOptions("paymentMethods")}
            />
          </CardBody>
        </Card>
      )}

      <Card>
        <CardHeader title="Submissions" description="Every time this document was sent to MyInvois, with LHDN's answer." />
        <CardBody className="p-0">
          {e.attempts.length === 0 ? (
            <EmptyState title="Not submitted yet" />
          ) : (
            <Table>
              <thead>
                <tr>
                  <th>When</th>
                  <th>Environment</th>
                  <th>Result</th>
                  <th>UUID</th>
                </tr>
              </thead>
              <tbody>
                {e.attempts.map((a) => (
                  <tr key={a.id}>
                    <td>{formatDateTime(a.createdAt)}</td>
                    <td>{a.environment}</td>
                    <td>
                      <Badge tone={a.status === "valid" ? "positive" : a.status === "rejected" || a.status === "invalid" ? "negative" : "info"}>{a.status}</Badge>
                    </td>
                    <td className="num">{a.externalUuid ?? "—"}</td>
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
