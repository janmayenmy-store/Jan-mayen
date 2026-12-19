import Link from "next/link";
import { notFound } from "next/navigation";
import { and, asc, desc, eq, isNull } from "drizzle-orm";
import { EntityForm } from "@/components/forms/entity-form";
import { Badge, Card, CardBody, CardHeader, DefinitionList, PageHeader, Table } from "@/components/ui";
import { requireUser } from "@/lib/auth/session";
import { can } from "@/lib/auth/rbac";
import { db, schema } from "@/lib/db";
import { addDays, formatDateTime, formatPeriod, localDate } from "@/lib/dates";
import { formatMYR, formatNumber } from "@/lib/money";
import { getSettings } from "@/lib/settings";
import { productVariantSales } from "@/lib/services/products";
import { label } from "@/lib/status";
import { VariantPlanning } from "./variant-planning";

export default async function ProductPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireUser("products.view");
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/.test(id)) notFound();
  const [p] = await db().select().from(schema.products).where(eq(schema.products.id, id));
  if (!p) notFound();
  const manage = can(user.role, "products.manage");
  const valuation = can(user.role, "inventory.valuation");
  const period = { start: addDays(localDate(), -89), end: localDate() };
  const [variants, levels, suppliers, sales, moves, inv] = await Promise.all([
    db().select().from(schema.variants).where(and(eq(schema.variants.productId, id), isNull(schema.variants.deletedAt))).orderBy(asc(schema.variants.position)),
    db()
      .select({ variantId: schema.stockLevels.variantId, warehouse: schema.warehouses.name, onHand: schema.stockLevels.onHand, available: schema.stockLevels.available, committed: schema.stockLevels.committed, reserved: schema.stockLevels.reserved, damaged: schema.stockLevels.damaged })
      .from(schema.stockLevels)
      .innerJoin(schema.variants, eq(schema.variants.id, schema.stockLevels.variantId))
      .innerJoin(schema.warehouses, eq(schema.warehouses.id, schema.stockLevels.warehouseId))
      .where(eq(schema.variants.productId, id)),
    db().select({ id: schema.suppliers.id, name: schema.suppliers.name }).from(schema.suppliers).where(eq(schema.suppliers.isActive, true)).orderBy(asc(schema.suppliers.name)),
    can(user.role, "sales.view") ? productVariantSales(id, period) : new Map(),
    can(user.role, "inventory.view")
      ? db()
          .select({ m: schema.stockMovements, variant: schema.variants.title, warehouse: schema.warehouses.name })
          .from(schema.stockMovements)
          .innerJoin(schema.variants, eq(schema.variants.id, schema.stockMovements.variantId))
          .innerJoin(schema.warehouses, eq(schema.warehouses.id, schema.stockMovements.warehouseId))
          .where(eq(schema.variants.productId, id))
          .orderBy(desc(schema.stockMovements.movementDate))
          .limit(20)
      : [],
    getSettings("inventory"),
  ]);
  const byVariant = (vid: string) => levels.filter((l) => l.variantId === vid);
  const sum = (vid: string, k: "onHand" | "available" | "committed" | "reserved" | "damaged") => byVariant(vid).reduce((a, l) => a + l[k], 0);
  const supplierName = suppliers.find((s) => s.id === p.defaultSupplierId)?.name;

  return (
    <>
      <PageHeader
        eyebrow={<Link href="/products">Products</Link>}
        title={p.title}
        description={[p.category, p.vendor, p.productType].filter(Boolean).join(" · ") || undefined}
        actions={<Badge tone={p.status === "ACTIVE" ? "positive" : "neutral"}>{p.status.toLowerCase()}</Badge>}
      />
      <div className="grid gap-4 xl:grid-cols-3">
        <Card>
          <CardBody>
            {p.images.length > 0 ? (
              <div className="grid grid-cols-3 gap-2">
                {p.images.slice(0, 6).map((img, i) => (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img key={img.url} src={img.url} alt={img.altText ?? p.title} className={i === 0 ? "col-span-3 aspect-square w-full rounded object-cover" : "aspect-square w-full rounded object-cover"} loading="lazy" />
                ))}
              </div>
            ) : (
              <div className="flex aspect-square items-center justify-center rounded bg-fog text-[12px] text-mist">No image</div>
            )}
          </CardBody>
        </Card>
        <Card className="xl:col-span-2">
          <CardHeader title="Details" description="Shopify fields are read-only here; edit them in Shopify." />
          <CardBody className="space-y-5">
            <DefinitionList
              items={[
                { label: "Handle", value: p.handle ?? "—" },
                { label: "Tags", value: p.tags.join(", ") || "—" },
                { label: "Last synced", value: formatDateTime(p.syncedAt) },
                { label: "Reporting collection", value: p.collectionName ?? "—" },
                { label: "Season", value: p.season ?? "—" },
                { label: "Default supplier", value: supplierName ?? "—" },
              ]}
            />
            {manage && (
              <div className="border-t border-line pt-4">
                <EntityForm
                  url={`/api/products/${p.id}`}
                  method="PATCH"
                  submitLabel="Save ERP fields"
                  fields={[
                    { name: "collectionName", label: "Reporting collection", hint: "Used to group sales by collection" },
                    { name: "season", label: "Season", placeholder: "e.g. Raya 2027" },
                    { name: "defaultSupplierId", label: "Default supplier", type: "select", options: suppliers.map((s) => ({ value: s.id, label: s.name })) },
                  ]}
                  initial={{ collectionName: p.collectionName ?? "", season: p.season ?? "", defaultSupplierId: p.defaultSupplierId ?? "" }}
                />
              </div>
            )}
            {p.descriptionHtml && (
              <details className="text-[12.5px] text-graphite">
                <summary className="cursor-pointer">Description (from Shopify)</summary>
                <p className="mt-2 whitespace-pre-wrap">{p.descriptionHtml.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim()}</p>
              </details>
            )}
          </CardBody>
        </Card>

        <Card className="xl:col-span-3">
          <CardHeader
            title="Variants"
            description={`Stock across all locations. Sales: ${formatPeriod(period)}. Blank planning fields use the defaults (reorder at ${inv.defaultReorderPoint}, order ${inv.defaultReorderQty}, lead time ${inv.defaultLeadTimeDays} days).`}
          />
          <CardBody className="overflow-x-auto p-0">
            <Table>
              <thead>
                <tr>
                  <th>Variant</th>
                  <th>SKU / barcode</th>
                  <th className="r">Price</th>
                  {valuation && <th className="r">Unit cost</th>}
                  <th className="r">On hand</th>
                  <th className="r">Available</th>
                  <th className="r">Committed</th>
                  <th className="r">Damaged</th>
                  <th className="r">Sold (90 d)</th>
                  <th>{manage ? "Reorder point · qty · lead days · supplier · status" : "Planning"}</th>
                </tr>
              </thead>
              <tbody>
                {variants.map((v) => {
                  const s = sales.get(v.id);
                  const cost = v.avgCost ?? v.shopifyUnitCost;
                  return (
                    <tr key={v.id}>
                      <td>
                        <div>{[v.color, v.size, v.design].filter(Boolean).join(" / ") || v.title}</div>
                        {v.status === "discontinued" && <Badge>Discontinued</Badge>}
                      </td>
                      <td className="font-mono text-[11.5px]">
                        {v.sku ?? <span className="text-caution">no SKU</span>}
                        {v.barcode && <div className="text-mist">{v.barcode}</div>}
                      </td>
                      <td className="r">{formatMYR(v.price)}</td>
                      {valuation && (
                        <td className="r">
                          {cost === null ? <Badge tone="caution">No cost</Badge> : formatMYR(cost)}
                          <div className="text-[10.5px] text-mist">{v.avgCost ? "ERP average" : v.shopifyUnitCost ? "Shopify cost" : ""}</div>
                        </td>
                      )}
                      <td className="r">{formatNumber(sum(v.id, "onHand"))}</td>
                      <td className="r">{formatNumber(sum(v.id, "available"))}</td>
                      <td className="r">{formatNumber(sum(v.id, "committed"))}</td>
                      <td className="r">{formatNumber(sum(v.id, "damaged"))}</td>
                      <td className="r">{s ? formatNumber(s.units) : 0}</td>
                      <td>
                        {manage ? (
                          <VariantPlanning row={{ id: v.id, reorderPoint: v.reorderPoint, reorderQty: v.reorderQty, leadTimeDays: v.leadTimeDays, preferredSupplierId: v.preferredSupplierId, status: v.status }} suppliers={suppliers} />
                        ) : (
                          <span className="text-[12px] text-graphite">
                            Reorder at {v.reorderPoint ?? inv.defaultReorderPoint} · order {v.reorderQty ?? inv.defaultReorderQty} · {v.leadTimeDays ?? inv.defaultLeadTimeDays} days
                          </span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </Table>
            {valuation && <p className="px-5 py-3 text-[11.5px] text-mist">Unit cost is the ERP weighted-average landed cost from goods receipts, or Shopify&apos;s &quot;cost per item&quot; until the first receipt. Set missing costs in Shopify or receive stock with a cost.</p>}
          </CardBody>
        </Card>

        {levels.length > 0 && (
          <Card>
            <CardHeader title="Stock by location" />
            <CardBody className="p-0">
              <Table>
                <thead>
                  <tr>
                    <th>Location</th>
                    <th>Variant</th>
                    <th className="r">On hand</th>
                    <th className="r">Available</th>
                  </tr>
                </thead>
                <tbody>
                  {levels.map((l, i) => (
                    <tr key={i}>
                      <td>{l.warehouse}</td>
                      <td>{variants.find((v) => v.id === l.variantId)?.title}</td>
                      <td className="r">{l.onHand}</td>
                      <td className="r">{l.available}</td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            </CardBody>
          </Card>
        )}

        {moves.length > 0 && (
          <Card className="xl:col-span-2">
            <CardHeader title="Recent stock movements" actions={<Link href={`/inventory/movements?product=${p.id}`} className="text-[12px] underline">All movements</Link>} />
            <CardBody className="overflow-x-auto p-0">
              <Table>
                <thead>
                  <tr>
                    <th>Date</th>
                    <th>Variant</th>
                    <th>Type</th>
                    <th>Location</th>
                    <th className="r">Qty</th>
                    <th className="r">After</th>
                    <th>Reference</th>
                  </tr>
                </thead>
                <tbody>
                  {moves.map(({ m, variant, warehouse }) => (
                    <tr key={m.id}>
                      <td className="whitespace-nowrap">{formatDateTime(m.movementDate)}</td>
                      <td>{variant}</td>
                      <td>{label(m.movementType)}</td>
                      <td>{warehouse}</td>
                      <td className="r">{m.quantity > 0 ? `+${m.quantity}` : m.quantity}</td>
                      <td className="r">{m.onHandAfter ?? "—"}</td>
                      <td className="text-[12px]">{m.referenceNo ?? m.referenceType ?? ""}</td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            </CardBody>
          </Card>
        )}
      </div>
    </>
  );
}
