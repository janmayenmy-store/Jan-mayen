import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { DocumentForm } from "@/components/forms/document-form";
import { Card, CardBody, CardHeader, Notice } from "@/components/ui";
import { requireUser } from "@/lib/auth/session";
import { latestRates } from "@/lib/services/fx";
import { orderDetail, supplierOptions } from "@/lib/services/purchasing-queries";
import { PO_COLUMNS, currencyLinks, poFields } from "../../po-fields";

export const metadata = { title: "Edit purchase order" };

export default async function EditOrderPage({ params }: { params: Promise<{ id: string }> }) {
  await requireUser("purchasing.manage");
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const [d, suppliers, rates] = await Promise.all([orderDetail(id), supplierOptions(), latestRates()]);
  if (!d) notFound();
  const opts = suppliers.some((s) => s.value === d.supplier.id) ? suppliers : [...suppliers, { value: d.supplier.id, label: `${d.supplier.name} (inactive)`, currency: d.supplier.currency }];
  return (
    <div className="space-y-4">
      <Link href={`/purchasing/orders/${id}`} className="inline-flex items-center gap-1 text-[12.5px] font-medium text-mist hover:text-ink">
        <ArrowLeft size={14} aria-hidden /> {d.po.poNo}
      </Link>
      <Card>
        <CardHeader title={`Edit ${d.po.poNo}`} />
        <CardBody>
          {d.po.status !== "draft" ? (
            <Notice tone="caution">Only draft purchase orders can be edited. This one is {d.po.status.replace(/_/g, " ")}.</Notice>
          ) : (
            <DocumentForm
              url={`/api/purchasing/orders/${id}`}
              method="PUT"
              submitLabel="Save changes"
              redirectTemplate={`/purchasing/orders/${id}`}
              fields={poFields(opts, rates)}
              columns={PO_COLUMNS}
              initial={{ supplierId: d.po.supplierId, orderDate: d.po.orderDate, expectedDate: d.po.expectedDate ?? "", currency: d.po.currency, exchangeRate: Number(d.po.exchangeRate), note: d.po.note ?? "" }}
              initialLines={d.lines.map((l) => ({ variantId: l.variantId, _label: l.label, quantity: l.quantity, unitCost: Number(l.unitCost), description: l.description ?? "" }))}
              linked={currencyLinks(opts, rates)}
              totals={{ qty: "quantity", amount: "unitCost", currencyField: "currency" }}
            />
          )}
        </CardBody>
      </Card>
    </div>
  );
}
