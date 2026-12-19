import { DocumentForm } from "@/components/forms/document-form";
import { Card, CardBody, CardHeader, Notice } from "@/components/ui";
import { requireUser } from "@/lib/auth/session";
import { getSettings } from "@/lib/settings";
import { warehouseOptions } from "@/lib/services/purchasing-queries";

export const metadata = { title: "New stock transfer" };

export default async function NewTransferPage() {
  await requireUser("inventory.manage");
  const [warehouses, inv] = await Promise.all([warehouseOptions(), getSettings("inventory")]);
  const usable = warehouses.filter((w) => w.type === "erp" || inv.shopifyStockMode === "push");
  const opts = usable.map((w) => ({ value: w.value, label: w.label }));
  return (
    <Card>
      <CardHeader title="New stock transfer" description="Saved as a draft. Shipping takes the units out of the sending location; receiving puts them into the other." />
      <CardBody>
        {usable.length < 2 ? (
          <Notice tone="caution" title="Two locations needed">
            Transfers need two ERP warehouses{inv.shopifyStockMode === "mirror" ? " (Shopify locations are adjusted in Shopify while Settings → Inventory is in mirror mode)" : ""}. Add one under Warehouses.
          </Notice>
        ) : (
          <DocumentForm
            url="/api/inventory/transfers"
            submitLabel="Save draft"
            redirectTemplate="/inventory/transfers/{id}"
            warehouseField="fromWarehouseId"
            fields={[
              { name: "fromWarehouseId", label: "From", type: "select", required: true, options: opts },
              { name: "toWarehouseId", label: "To", type: "select", required: true, options: opts },
              { name: "note", label: "Note", type: "textarea", span: 2, placeholder: "Courier, tracking number, reason" },
            ]}
            columns={[
              { name: "variantId", label: "Product", type: "variant", width: "60%" },
              { name: "quantity", label: "Qty", type: "number", width: "120px" },
            ]}
            initial={{ fromWarehouseId: usable.find((w) => w.isDefault)?.value ?? usable[0].value }}
          />
        )}
        <p className="mt-4 text-[11.5px] text-mist">The product search shows units on hand at the &ldquo;From&rdquo; location.</p>
      </CardBody>
    </Card>
  );
}
