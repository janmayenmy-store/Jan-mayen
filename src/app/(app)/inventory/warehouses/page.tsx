import { ActionButton } from "@/components/forms/action-button";
import { EntityForm, type FieldDef } from "@/components/forms/entity-form";
import { Badge, Card, CardBody, CardHeader, Table } from "@/components/ui";
import { requireUser } from "@/lib/auth/session";
import { can } from "@/lib/auth/rbac";
import { formatMYR, formatNumber } from "@/lib/money";
import { getSettings } from "@/lib/settings";
import { listWarehouses } from "@/lib/services/inventory-queries";

export const metadata = { title: "Warehouses" };

const ERP_FIELDS: FieldDef[] = [
  { name: "code", label: "Code", required: true, placeholder: "e.g. KL-STUDIO", hint: "Short, unique; shown as a column on the stock page" },
  { name: "name", label: "Name", required: true },
  { name: "address", label: "Address", type: "textarea", span: 2 },
  { name: "isDefault", label: "Default location for receiving stock", type: "checkbox", span: 2 },
];
const SHOPIFY_FIELDS: FieldDef[] = [
  { name: "address", label: "Address", type: "textarea", span: 2, hint: "Name and code come from Shopify." },
  { name: "isDefault", label: "Default location for receiving stock", type: "checkbox", span: 2 },
];

export default async function WarehousesPage() {
  const user = await requireUser("inventory.view");
  const [rows, inv] = await Promise.all([listWarehouses(), getSettings("inventory")]);
  const manage = can(user.role, "inventory.warehouses");
  const valuation = can(user.role, "inventory.valuation");

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader
          title="Locations"
          description={`Shopify locations are created by the Shopify sync and ${inv.shopifyStockMode === "push" ? "receive ERP stock changes as pushes (push mode)" : "mirror Shopify's quantities (mirror mode)"}. ERP warehouses — a studio, back room or 3PL — are managed only here.`}
        />
        <CardBody className="p-0">
          <Table>
            <thead>
              <tr>
                <th>Location</th>
                <th>Type</th>
                <th className="r">SKUs in stock</th>
                <th className="r">On hand</th>
                <th className="r">Damaged</th>
                {valuation && <th className="r">Value at cost</th>}
                {manage && <th aria-label="Actions" />}
              </tr>
            </thead>
            <tbody>
              {rows.map((w) => (
                <tr key={w.id} className={w.isActive ? undefined : "opacity-60"}>
                  <td className="align-top">
                    <div className="flex flex-wrap items-center gap-2 font-semibold">
                      {w.name} <span className="num text-[11.5px] font-medium text-mist">{w.code}</span>
                      {w.isDefault && <Badge tone="info">Default</Badge>}
                      {!w.isActive && <Badge>Inactive</Badge>}
                    </div>
                    {w.address && <div className="whitespace-pre-line text-[11.5px] text-mist">{w.address}</div>}
                    {manage && (
                      <details className="mt-2">
                        <summary className="cursor-pointer text-[12px] font-semibold text-graphite hover:text-ink">Edit</summary>
                        <div className="mt-3 max-w-xl">
                          <EntityForm
                            url={`/api/inventory/warehouses/${w.id}`}
                            method="PATCH"
                            submitLabel="Save"
                            fields={w.type === "erp" ? ERP_FIELDS : SHOPIFY_FIELDS}
                            initial={{ code: w.code, name: w.name, address: w.address ?? "", isDefault: w.isDefault }}
                          />
                        </div>
                      </details>
                    )}
                  </td>
                  <td className="align-top text-[12.5px]">
                    {w.type === "shopify_location" ? (
                      <>
                        <Badge tone="info">Shopify location</Badge>
                        <div className="mt-1 text-mist">{inv.shopifyStockMode === "push" ? "ERP changes pushed" : "Mirrors Shopify"}</div>
                      </>
                    ) : (
                      <Badge tone="neutral">ERP warehouse</Badge>
                    )}
                  </td>
                  <td className="r num align-top">{formatNumber(w.skus)}</td>
                  <td className="r num align-top">{formatNumber(w.onHand)}</td>
                  <td className="r num align-top">{w.damaged ? formatNumber(w.damaged) : "—"}</td>
                  {valuation && <td className="r num align-top">{formatMYR(w.value)}</td>}
                  {manage && (
                    <td className="r align-top">
                      {w.type === "erp" && (
                        <ActionButton
                          url={`/api/inventory/warehouses/${w.id}`}
                          body={{ action: w.isActive ? "deactivate" : "activate" }}
                          variant="ghost"
                          size="sm"
                          confirm={w.isActive ? `Deactivate ${w.name}? It must be empty, with no open transfers, stocktakes or draft receipts.` : undefined}
                        >
                          {w.isActive ? "Deactivate" : "Reactivate"}
                        </ActionButton>
                      )}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </Table>
        </CardBody>
      </Card>

      {manage && (
        <Card className="max-w-3xl">
          <CardHeader title="Add an ERP warehouse" description="For stock Shopify does not track: a studio, sample room, consignment or 3PL. Sell from it by transferring stock to a Shopify location." />
          <CardBody>
            <EntityForm url="/api/inventory/warehouses" submitLabel="Add warehouse" fields={ERP_FIELDS} initial={{ isDefault: false }} />
          </CardBody>
        </Card>
      )}
    </div>
  );
}
