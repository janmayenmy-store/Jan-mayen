import Link from "next/link";
import { ActionButton } from "@/components/forms/action-button";
import { SelectFilter } from "@/components/forms/filters";
import { Badge, Card, CardBody, CardHeader, EmptyState, LinkButton, Notice, Table } from "@/components/ui";
import { can } from "@/lib/auth/rbac";
import { requireUser } from "@/lib/auth/session";
import { formatDate, formatDateTime } from "@/lib/dates";
import { KIND_LABELS } from "@/lib/einvoice/codes";
import { companyParty } from "@/lib/einvoice/parties";
import { formatMoney, formatMYR } from "@/lib/money";
import { readParams, type SearchParams } from "@/lib/page";
import { getSettings } from "@/lib/settings";
import { credentialMetadata } from "@/lib/integrations/credentials";
import { einvoiceWorklist, listEinvoiceDocuments } from "@/lib/services/einvoices";
import { STATUS_LABEL, STATUS_TONE } from "./status";

export const metadata = { title: "e-Invoices" };

const monthLabel = (ym: string) => new Intl.DateTimeFormat("en-MY", { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${ym}-01T00:00:00Z`));

export default async function EinvoicesPage({ searchParams }: { searchParams: SearchParams }) {
  const user = await requireUser("accounting.view");
  const params = await readParams(searchParams);
  const manage = can(user.role, "accounting.manage");
  const [docs, work, company, einvoice, creds, readyDocs] = await Promise.all([
    listEinvoiceDocuments({ status: params.status, kind: params.kind }),
    einvoiceWorklist(),
    getSettings("company"),
    getSettings("einvoice"),
    credentialMetadata(),
    listEinvoiceDocuments({ status: "ready", limit: 500 }),
  ]);
  const connected = !!creds[einvoice.environment === "sandbox" ? "myinvois_sandbox" : "myinvois_production"];
  const me = companyParty(company, einvoice);
  const missing = [
    !me.tin && "TIN",
    !me.idNumber && "registration no.",
    !me.msicCode && "MSIC code",
    !me.address.line0 && "address",
    !me.address.city && "city",
    !me.address.postcode && "postcode",
    !me.address.state && "state",
    !me.phone && "phone",
    !me.email && "email",
  ].filter(Boolean) as string[];
  const monthsToDo = work.months.filter((m) => m.ended && (!m.document || ["draft", "ready", "invalid"].includes(m.document.status)));
  const refundMonthsToDo = work.refundMonths.filter((m) => m.ended && (!m.document || ["draft", "ready", "invalid"].includes(m.document.status)));
  const todo = monthsToDo.length + refundMonthsToDo.length + work.refundsIndividual.length + work.selfBilled.length + work.selfBilledCredits.length;

  return (
    <div className="space-y-6">
      <div className="grid gap-4 lg:grid-cols-2">
        <Notice tone={einvoice.environment === "production" ? "caution" : "info"} title={einvoice.environment === "production" ? "Production: documents go to LHDN" : "Sandbox: test submissions only"}>
          {einvoice.environment === "production"
            ? "Submitted documents are legal e-Invoices and cannot be changed. Cancel within 72 hours if one is wrong."
            : "Documents are checked against LHDN's pre-production system and have no legal effect. Change this in Settings → Company once the sandbox tests pass."}{" "}
          Version {einvoice.documentVersion}
          {einvoice.documentVersion === "1.0" ? " (no digital signature)." : " (signed)."}
        </Notice>
        {!connected && (
          <Notice tone="caution" title={`MyInvois ${einvoice.environment} not connected`}>
            Documents can be prepared and checked, but not submitted, until the ERP system&apos;s client ID and secret for the {einvoice.environment} are entered in Settings → Integrations.
          </Notice>
        )}
        {missing.length > 0 ? (
          <Notice tone="caution" title="Company details incomplete">
            Add the company {missing.join(", ")} in Settings → Company. Every document stays a draft until then.
          </Notice>
        ) : (
          <Notice tone="positive" title="Company details complete">
            {me.name} · TIN {me.tin} · MSIC {me.msicCode}
          </Notice>
        )}
      </div>

      <Card>
        <CardHeader
          title="To prepare"
          description="Months that have ended, refunds on orders with individual e-Invoices, and supplier documents that JAN MAYEN must self-bill. Orders whose buyer gave a TIN can get an individual e-Invoice from the order page."
        />
        <CardBody className="p-0">
          {todo === 0 ? (
            <EmptyState title="Nothing waiting" description="Every ended month and every self-billed supplier document has an e-Invoice." />
          ) : (
            <Table>
              <thead>
                <tr>
                  <th>Document</th>
                  <th>Covers</th>
                  <th>Now</th>
                  <th aria-label="Action" />
                </tr>
              </thead>
              <tbody>
                {monthsToDo.map((m) => (
                  <tr key={`m-${m.ym}`}>
                    <td className="font-semibold">Consolidated invoice</td>
                    <td>
                      {monthLabel(m.ym)} · {m.orders} order{m.orders === 1 ? "" : "s"}
                    </td>
                    <td>{m.document ? <Badge tone={STATUS_TONE[m.document.status]}>{STATUS_LABEL[m.document.status]}</Badge> : <span className="text-mist">Not prepared</span>}</td>
                    <td className="r">
                      {manage && (
                        <ActionButton url="/api/accounting/einvoices" body={{ type: "consolidated", month: m.ym }} size="sm">
                          {m.document ? "Prepare again" : "Prepare"}
                        </ActionButton>
                      )}
                    </td>
                  </tr>
                ))}
                {refundMonthsToDo.map((m) => (
                  <tr key={`r-${m.ym}`}>
                    <td className="font-semibold">Consolidated refund note</td>
                    <td>
                      {monthLabel(m.ym)} · {m.refunds} refund{m.refunds === 1 ? "" : "s"}
                    </td>
                    <td>{m.document ? <Badge tone={STATUS_TONE[m.document.status]}>{STATUS_LABEL[m.document.status]}</Badge> : <span className="text-mist">Not prepared</span>}</td>
                    <td className="r">
                      {manage && (
                        <ActionButton url="/api/accounting/einvoices" body={{ type: "consolidated_refund", month: m.ym }} size="sm">
                          {m.document ? "Prepare again" : "Prepare"}
                        </ActionButton>
                      )}
                    </td>
                  </tr>
                ))}
                {work.refundsIndividual.map((r) => (
                  <tr key={`ri-${r.id}`}>
                    <td className="font-semibold">Refund note</td>
                    <td>
                      Order {r.order_number} · {formatMYR(Number(r.amount))} on {formatDate(r.refunded_at)}
                    </td>
                    <td className="text-mist">Not prepared</td>
                    <td className="r">
                      {manage && (
                        <ActionButton url="/api/accounting/einvoices" body={{ type: "refund", refundId: r.id }} size="sm">
                          Prepare
                        </ActionButton>
                      )}
                    </td>
                  </tr>
                ))}
                {work.selfBilled.map((i) => (
                  <tr key={`sb-${i.id}`}>
                    <td className="font-semibold">Self-billed invoice</td>
                    <td>
                      <Link href={`/purchasing/invoices/${i.id}`} className="hover:underline">
                        {i.supplier} {i.supplier_invoice_no}
                      </Link>{" "}
                      · {formatMoney(Number(i.total), i.currency)} · {formatDate(i.invoice_date)}
                    </td>
                    <td className="text-mist">Not prepared</td>
                    <td className="r">
                      {manage && (
                        <ActionButton url="/api/accounting/einvoices" body={{ type: "self_billed_invoice", supplierInvoiceId: i.id }} size="sm">
                          Prepare
                        </ActionButton>
                      )}
                    </td>
                  </tr>
                ))}
                {work.selfBilledCredits.map((c) => (
                  <tr key={`sbc-${c.id}`}>
                    <td className="font-semibold">Self-billed credit note</td>
                    <td>
                      {c.supplier} {c.supplier_credit_note_no} · {formatMoney(Number(c.total), c.currency)} · {formatDate(c.credit_date)}
                    </td>
                    <td className="text-mist">Not prepared</td>
                    <td className="r">
                      {manage && (
                        <ActionButton url="/api/accounting/einvoices" body={{ type: "self_billed_credit_note", creditNoteId: c.id }} size="sm">
                          Prepare
                        </ActionButton>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </Table>
          )}
        </CardBody>
      </Card>

      <Card>
        <CardHeader
          title="Documents"
          description="Each document is checked against LHDN's published rules when it is prepared. A draft lists what to fix; a ready document can be submitted."
          actions={
            <div className="flex flex-wrap gap-2">
              {manage && connected && readyDocs.length > 0 && (
                <ActionButton
                  url="/api/accounting/einvoices/submit"
                  body={{ ids: readyDocs.map((d) => d.id) }}
                  variant="primary"
                  size="sm"
                  confirm={`Submit ${readyDocs.length} ready document${readyDocs.length === 1 ? "" : "s"} to MyInvois ${einvoice.environment}?${einvoice.environment === "production" ? " Production e-Invoices are legal documents." : ""}`}
                >
                  Submit {readyDocs.length} ready
                </ActionButton>
              )}
              <SelectFilter basePath="/accounting/einvoices" params={params} name="status" label="Status" options={Object.entries(STATUS_LABEL).map(([value, label]) => ({ value, label }))} />
              <SelectFilter basePath="/accounting/einvoices" params={params} name="kind" label="Type" options={Object.entries(KIND_LABELS).map(([value, label]) => ({ value, label }))} />
            </div>
          }
        />
        <CardBody className="p-0">
          {docs.length === 0 ? (
            <EmptyState title="No documents" description={params.status || params.kind ? "None match the filter." : "Prepare one from the list above."} />
          ) : (
            <Table>
              <thead>
                <tr>
                  <th>Number</th>
                  <th>Type</th>
                  <th>Counterparty</th>
                  <th className="r">Payable</th>
                  <th>Status</th>
                  <th>Updated</th>
                </tr>
              </thead>
              <tbody>
                {docs.map((d) => (
                  <tr key={d.id}>
                    <td>
                      <Link href={`/accounting/einvoices/${d.id}`} className="font-semibold hover:underline">
                        {d.codeNumber ?? d.id.slice(0, 8)}
                      </Link>
                    </td>
                    <td>
                      {KIND_LABELS[d.kind] ?? d.kind}
                      {d.isConsolidated && <div className="text-[11.5px] text-mist">Consolidated · {d.lines} lines</div>}
                    </td>
                    <td>{d.kind.startsWith("self_billed") ? d.supplier : d.buyer}</td>
                    <td className="r num">{d.totalPayable === null ? "—" : formatMoney(Number(d.totalPayable), d.currency)}</td>
                    <td>
                      <Badge tone={STATUS_TONE[d.status]}>{STATUS_LABEL[d.status]}</Badge>
                      {d.environment === "sandbox" && d.status !== "draft" && d.status !== "ready" && <span className="ml-1 text-[11.5px] text-mist">sandbox</span>}
                      {d.errors > 0 && (
                        <div className="mt-1 text-[11.5px] text-negative">
                          {d.errors} error{d.errors === 1 ? "" : "s"}
                        </div>
                      )}
                      {d.errors === 0 && d.warnings > 0 && (
                        <div className="mt-1 text-[11.5px] text-caution">
                          {d.warnings} note{d.warnings === 1 ? "" : "s"}
                        </div>
                      )}
                    </td>
                    <td className="text-mist">{formatDateTime(d.updatedAt)}</td>
                  </tr>
                ))}
              </tbody>
            </Table>
          )}
        </CardBody>
      </Card>

      {manage && (
        <div className="flex justify-end">
          <LinkButton href="/settings" variant="ghost">
            e-Invoice settings
          </LinkButton>
        </div>
      )}
    </div>
  );
}
