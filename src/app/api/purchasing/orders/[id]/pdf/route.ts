import { documentResponse, notFound, route, zUuid } from "@/lib/api";
import { audit } from "@/lib/audit";
import type { ReportDoc } from "@/lib/export";
import { getSettings } from "@/lib/settings";
import { label } from "@/lib/status";
import { orderDetail } from "@/lib/services/purchasing-queries";

/** The purchase order as a PDF to send to the supplier. Drafts are marked as such. */
export const GET = route({ permission: "purchasing.view" }, async ({ params, user, client }) => {
  const id = zUuid.parse(params.id);
  const d = await orderDetail(id);
  if (!d) throw notFound("Purchase order");
  const company = await getSettings("company");
  const draft = d.po.status === "draft";
  const total = d.lines.reduce((a, l) => a + l.quantity * Number(l.unitCost), 0);
  const doc: ReportDoc = {
    title: `${draft ? "DRAFT " : ""}Purchase order ${d.po.poNo}`,
    subtitle: [company.legalName, company.registrationNo && `(${company.registrationNo})`].filter(Boolean).join(" "),
    meta: [
      { label: "Supplier", value: `${d.supplier.name} (${d.supplier.code})` },
      ...(d.supplier.address ? [{ label: "Supplier address", value: d.supplier.address }] : []),
      { label: "Order date", value: d.po.orderDate },
      ...(d.po.expectedDate ? [{ label: "Expected delivery", value: d.po.expectedDate }] : []),
      { label: "Currency", value: d.po.currency },
      { label: "Payment terms", value: `${d.supplier.paymentTermsDays} days` },
      { label: "Status", value: label(d.po.status) },
      ...(company.address ? [{ label: "Deliver to", value: company.address }] : []),
    ],
    kpis: [],
    sheets: [
      {
        name: "Lines",
        columns: [
          { key: "item", label: "Item", width: 34 },
          { key: "sku", label: "SKU", width: 14 },
          { key: "size", label: "Size", width: 8 },
          { key: "color", label: "Colour", width: 10 },
          { key: "qty", label: "Qty", format: "integer", width: 7 },
          { key: "unit", label: `Unit cost (${d.po.currency})`, format: "number", width: 12 },
          { key: "amount", label: `Amount (${d.po.currency})`, format: "number", width: 13 },
        ],
        rows: [
          ...d.lines.map((l) => ({ item: l.description ? `${l.label} — ${l.description}` : l.label, sku: l.sku, size: l.size, color: l.color, qty: l.quantity, unit: Number(l.unitCost), amount: Math.round(l.quantity * Number(l.unitCost) * 100) / 100 })),
          { item: "Total", qty: d.lines.reduce((a, l) => a + l.quantity, 0), amount: Math.round(total * 100) / 100 },
        ],
      },
    ],
    notes: [d.po.note, draft ? "Draft: not yet approved. Do not supply against this document." : null, company.email || company.phone ? `Questions: ${[company.email, company.phone].filter(Boolean).join(" · ")}` : null].filter(
      (x): x is string => !!x,
    ),
  };
  await audit({ userId: user.id, action: "purchasing.po.pdf", entityType: "purchase_order", entityId: id, summary: d.po.poNo, ...client });
  return documentResponse(doc, "pdf", d.po.poNo);
});
