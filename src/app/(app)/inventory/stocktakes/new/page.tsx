import { EntityForm } from "@/components/forms/entity-form";
import { Card, CardBody, CardHeader, Notice } from "@/components/ui";
import { requireUser } from "@/lib/auth/session";
import { getSettings } from "@/lib/settings";
import { warehouseOptions } from "@/lib/services/purchasing-queries";

export const metadata = { title: "New stocktake" };

export default async function NewStocktakePage() {
  await requireUser("inventory.manage");
  const [warehouses, inv] = await Promise.all([warehouseOptions(), getSettings("inventory")]);
  const usable = warehouses.filter((w) => w.type === "erp" || inv.shopifyStockMode === "push");
  return (
    <Card className="max-w-3xl">
      <CardHeader title="New stocktake" description="Creates a count sheet of every tracked variant at the location, with the system quantity at this moment." />
      <CardBody>
        {usable.length === 0 ? (
          <Notice tone="caution">No ERP warehouse to count. Shopify locations are counted in Shopify while Settings → Inventory is in mirror mode.</Notice>
        ) : (
          <EntityForm
            url="/api/inventory/stocktakes"
            submitLabel="Start counting"
            redirectTemplate="/inventory/stocktakes/{id}"
            columns={1}
            initial={{ warehouseId: usable.find((w) => w.isDefault)?.value ?? usable[0].value }}
            fields={[
              { name: "warehouseId", label: "Location", type: "select", required: true, options: usable.map((w) => ({ value: w.value, label: w.label })) },
              { name: "productQuery", label: "Only count products matching", placeholder: "e.g. Kebaya, or a collection, type or vendor", hint: "Leave blank to count everything at the location (a full count)." },
              { name: "note", label: "Note", type: "textarea", placeholder: "Who is counting, which shelves" },
            ]}
          />
        )}
        <p className="mt-4 text-[11.5px] text-mist">
          Posting sets on-hand to the counted quantity for every counted line; uncounted lines are left unchanged. Post promptly after counting, or pause fulfilment from this location while counting: units that move between the count and posting are overwritten by the count.
        </p>
      </CardBody>
    </Card>
  );
}
