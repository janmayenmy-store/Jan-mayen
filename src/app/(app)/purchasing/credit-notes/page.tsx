import Link from "next/link";
import { Plus } from "lucide-react";
import { SelectFilter } from "@/components/forms/filters";
import { Badge, Card, CardBody, EmptyState, LinkButton, Table } from "@/components/ui";
import { requireUser } from "@/lib/auth/session";
import { can } from "@/lib/auth/rbac";
import { formatDate } from "@/lib/dates";
import { formatMoney, formatMYR } from "@/lib/money";
import { readParams, type SearchParams } from "@/lib/page";
import { label } from "@/lib/status";
import { supplierOptions } from "@/lib/services/purchasing-queries";
import { listSupplierCredits } from "@/lib/services/supplier-credits-queries";
import { creditTone } from "../tones";

export const metadata = { title: "Supplier credit notes" };

const STATUSES = [
  { value: "open", label: "Unused credit" },
  ...["draft", "posted", "partially_applied", "applied", "void"].map((s) => ({ value: s, label: label(s) })),
];

export default async function CreditNotesPage({ searchParams }: { searchParams: SearchParams }) {
  const user = await requireUser("purchasing.view");
  const params = await readParams(searchParams);
  const [rows, suppliers] = await Promise.all([listSupplierCredits({ status: params.status, supplierId: params.supplier }), supplierOptions(false)]);
  const manage = can(user.role, "accounting.manage");
  return (
    <>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap gap-3">
          <SelectFilter basePath="/purchasing/credit-notes" params={params} name="status" label="Status" options={STATUSES} />
          <SelectFilter basePath="/purchasing/credit-notes" params={params} name="supplier" label="Supplier" options={suppliers.map((s) => ({ value: s.value, label: s.label }))} />
        </div>
        {manage && (
          <LinkButton href="/purchasing/credit-notes/new" variant="primary">
            <Plus size={15} aria-hidden /> Record credit note
          </LinkButton>
        )}
      </div>
      <Card>
        <CardBody className="p-0">
          {rows.length === 0 ? (
            <EmptyState
              title="No supplier credit notes"
              description="Record each credit note a supplier issues: for goods you returned (start from the return), or a price reduction or rebate on an invoice. Posting reduces what you owe them."
            />
          ) : (
            <Table>
              <thead>
                <tr>
                  <th>Credit note</th>
                  <th>Supplier</th>
                  <th>For</th>
                  <th className="r">Total</th>
                  <th className="r">Unused</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((c) => {
                  const unused = ["posted", "partially_applied"].includes(c.status) ? Number(c.total_myr) - Number(c.amount_applied_myr) : 0;
                  return (
                    <tr key={c.id}>
                      <td>
                        <Link href={`/purchasing/credit-notes/${c.id}`} className="font-semibold hover:underline">
                          {c.supplier_credit_note_no}
                        </Link>
                        <div className="num text-[11.5px] text-mist">
                          {c.credit_no} · {formatDate(c.credit_date)}
                        </div>
                      </td>
                      <td>{c.supplier}</td>
                      <td className="text-[12.5px]">
                        {c.return_id && (
                          <Link href={`/purchasing/returns/${c.return_id}`} className="num hover:underline">
                            {c.return_no}
                          </Link>
                        )}
                        {c.return_id && c.invoice_id && " · "}
                        {c.invoice_id && (
                          <Link href={`/purchasing/invoices/${c.invoice_id}`} className="hover:underline">
                            {c.invoice_no}
                          </Link>
                        )}
                        {!c.return_id && !c.invoice_id && <span className="text-mist">General credit</span>}
                      </td>
                      <td className="r num">
                        {formatMYR(c.total_myr)}
                        {c.currency !== "MYR" && <div className="text-[11.5px] text-mist">{formatMoney(c.total, c.currency)}</div>}
                      </td>
                      <td className={unused > 0.004 ? "r num text-caution" : "r num"}>{unused > 0.004 ? formatMYR(unused) : "—"}</td>
                      <td>
                        <Badge tone={creditTone(c.status)}>{label(c.status)}</Badge>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </Table>
          )}
        </CardBody>
      </Card>
    </>
  );
}
