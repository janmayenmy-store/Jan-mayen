import { DocumentForm } from "@/components/forms/document-form";
import { Card, CardBody, CardHeader } from "@/components/ui";
import { requireUser } from "@/lib/auth/session";
import { getSettings } from "@/lib/settings";
import { ADJUSTMENT_REASONS } from "@/lib/services/inventory-ops";
import { warehouseOptions } from "@/lib/services/purchasing-queries";

export const metadata = { title: "New stock adjustment" };

export default async function NewAdjustmentPage() {
  await requireUser("inventory.manage");
  const [warehouses, inv] = await Promise.all([warehouseOptions(), getSettings("inventory")]);
  const usable = warehouses.filter((w) => w.type === "erp" || inv.shopifyStockMode === "push");
  return (
    <Card>
      <CardHeader
        title="New stock adjustment"
        description={
          inv.shopifyStockMode === "push"
            ? "Saved as a draft. Posting changes stock, pushes the change to Shopify for Shopify locations, and books the value at average cost."
            : "Saved as a draft. Posting changes stock and books the value at average cost. Shopify locations are not listed: in mirror mode their stock is adjusted in Shopify."
        }
      />
      <CardBody>
        <DocumentForm
          url="/api/inventory/adjustments"
          submitLabel="Save draft"
          redirectTemplate="/inventory/adjustments/{id}"
          warehouseField="warehouseId"
          fields={[
            { name: "warehouseId", label: "Location", type: "select", required: true, options: usable.map((w) => ({ value: w.value, label: w.label })) },
            { name: "reason", label: "Reason", type: "select", required: true, options: Object.entries(ADJUSTMENT_REASONS).map(([value, label]) => ({ value, label })) },
            { name: "note", label: "Note", type: "textarea", span: 2, placeholder: "What happened, who checked it" },
          ]}
          columns={[
            { name: "variantId", label: "Product", type: "variant", width: "46%" },
            { name: "quantity", label: "Qty", type: "number", width: "110px" },
            { name: "note", label: "Line note", type: "text" },
          ]}
          initial={{ warehouseId: usable.find((w) => w.isDefault)?.value ?? usable[0]?.value ?? "", reason: "correction" }}
        />
        <ul className="mt-5 space-y-1 text-[11.5px] text-mist">
          <li>Count correction, found stock, other: enter + to add units, − to remove them.</li>
          <li>Damaged: enter the number of units now damaged. They stay on hand but stop being available to sell.</li>
          <li>Write-off, sample, gift: enter the units taken out (as a positive number). Samples and gifts are booked to 6020 Influencers &amp; content production; write-offs and count losses to 5010 Inventory shrinkage &amp; write-offs.</li>
        </ul>
      </CardBody>
    </Card>
  );
}
