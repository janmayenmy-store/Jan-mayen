import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { ActionButton } from "@/components/forms/action-button";
import { Badge, Card, CardBody, CardHeader, DefinitionList, Notice, Table } from "@/components/ui";
import { requireUser } from "@/lib/auth/session";
import { can } from "@/lib/auth/rbac";
import { formatDate, formatDateTime } from "@/lib/dates";
import { formatMYR, formatNumber } from "@/lib/money";
import { label } from "@/lib/status";
import { requisitionDetail } from "@/lib/services/purchasing-queries";
import { poTone, reqTone } from "../../tones";

export const metadata = { title: "Requisition" };

const SOURCE: Record<string, string> = { line: "chosen on this line", variant: "variant's preferred supplier", product: "product's default supplier" };

export default async function RequisitionPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireUser("purchasing.view");
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const r = await requisitionDetail(id);
  if (!r) notFound();
  const manage = can(user.role, "purchasing.manage");
  const approver = can(user.role, "purchasing.approve");
  const url = `/api/purchasing/requisitions/${id}`;
  const missingSupplier = r.lines.filter((l) => !l.supplier).length;
  const estimate = r.lines.reduce((a, l) => (l.estimatedUnitCost == null ? a : a + l.quantity * Number(l.estimatedUnitCost)), 0);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <Link href="/purchasing/requisitions" className="mb-2 inline-flex items-center gap-1 text-[12.5px] font-medium text-mist hover:text-ink">
            <ArrowLeft size={14} aria-hidden /> Requisitions
          </Link>
          <h2 className="flex items-center gap-3 text-[22px] font-bold tracking-tight text-ink">
            <span className="num">{r.requisitionNo}</span> <Badge tone={reqTone(r.status)}>{label(r.status)}</Badge>
          </h2>
        </div>
        <div className="flex flex-wrap gap-2">
          {manage && r.status === "draft" && (
            <ActionButton url={url} body={{ action: "submit" }} variant={approver ? "secondary" : "primary"}>
              Submit for approval
            </ActionButton>
          )}
          {approver && r.status === "submitted" && r.requestedBy !== user.id && (
            <ActionButton url={url} body={{ action: "approve" }} variant="primary">
              Approve
            </ActionButton>
          )}
          {approver && r.status === "submitted" && (
            <ActionButton url={url} body={{ action: "reject" }} variant="danger" confirm="Reject this requisition?">
              Reject
            </ActionButton>
          )}
          {manage && r.status === "approved" && (
            <ActionButton url={url} body={{ action: "convert" }} variant="primary" confirm="Create one draft purchase order per supplier from this requisition?">
              Create purchase orders
            </ActionButton>
          )}
        </div>
      </div>

      {r.status === "submitted" && (!approver || r.requestedBy === user.id) && (
        <Notice tone="info">Waiting for a purchasing approver (a Finance Manager, a Director or the Super Administrator) other than the person who raised it.</Notice>
      )}
      {r.status === "approved" && missingSupplier > 0 && (
        <Notice tone="caution" title="Supplier missing">
          {missingSupplier} line{missingSupplier === 1 ? " has" : "s have"} no supplier and no default on the variant or product. Set a preferred supplier on the product, or the conversion will stop and say which items.
        </Notice>
      )}

      <div className="grid gap-5 lg:grid-cols-3 lg:items-start">
        <Card className="lg:col-span-2">
          <CardHeader title="Items" />
          <CardBody className="p-0">
            <Table>
              <thead>
                <tr>
                  <th>Product</th>
                  <th className="r">Qty</th>
                  <th>Supplier</th>
                  <th className="r">Est. unit cost</th>
                  <th className="r">Est. total</th>
                </tr>
              </thead>
              <tbody>
                {r.lines.map((l) => (
                  <tr key={l.id}>
                    <td>
                      {l.label}
                      <div className="num text-[11.5px] text-mist">
                        {l.sku ?? "No SKU"}
                        {l.note && <span className="font-sans"> · {l.note}</span>}
                      </div>
                    </td>
                    <td className="r num">{formatNumber(l.quantity)}</td>
                    <td>
                      {l.supplier ?? <span className="text-negative">None set</span>}
                      {l.supplierSource && <div className="text-[11.5px] text-mist">{SOURCE[l.supplierSource]}</div>}
                    </td>
                    <td className="r num">{l.estimatedUnitCost == null ? "—" : formatMYR(l.estimatedUnitCost)}</td>
                    <td className="r num">{l.estimatedUnitCost == null ? "—" : formatMYR(l.quantity * Number(l.estimatedUnitCost))}</td>
                  </tr>
                ))}
                <tr className="font-semibold">
                  <td>Total</td>
                  <td className="r num">{formatNumber(r.lines.reduce((a, l) => a + l.quantity, 0))}</td>
                  <td />
                  <td />
                  <td className="r num">{formatMYR(estimate)}</td>
                </tr>
              </tbody>
            </Table>
          </CardBody>
        </Card>
        <div className="space-y-5">
          <Card>
            <CardHeader title="Details" />
            <CardBody>
              <DefinitionList
                items={[
                  { label: "Requested by", value: r.requestedByName },
                  { label: "Created", value: formatDateTime(r.createdAt) },
                  { label: "Needed by", value: formatDate(r.neededBy) },
                  { label: "Approved by", value: r.approvedByName ? `${r.approvedByName}, ${formatDateTime(r.approvedAt)}` : null },
                  { label: "Note", value: r.note ? <span className="whitespace-pre-line">{r.note}</span> : null },
                ]}
              />
            </CardBody>
          </Card>
          {r.purchaseOrders.length > 0 && (
            <Card>
              <CardHeader title="Purchase orders" />
              <CardBody>
                <ul className="space-y-2 text-[13px]">
                  {r.purchaseOrders.map((p) => (
                    <li key={p.id} className="flex items-center justify-between">
                      <Link href={`/purchasing/orders/${p.id}`} className="num font-semibold hover:underline">
                        {p.poNo}
                      </Link>
                      <Badge tone={poTone(p.status)}>{label(p.status)}</Badge>
                    </li>
                  ))}
                </ul>
              </CardBody>
            </Card>
          )}
        </div>
      </div>
    </div>
  );
}
