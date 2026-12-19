import Link from "next/link";
import { BarList, KpiCard } from "@/components/charts/kpi";
import { ExportLinks } from "@/components/export-links";
import { SearchBox, SelectFilter } from "@/components/forms/filters";
import { Card, CardBody, CardHeader, EmptyState, Notice, Pagination, Table, hrefWith } from "@/components/ui";
import { requireUser } from "@/lib/auth/session";
import { can } from "@/lib/auth/rbac";
import { formatMYR, formatNumber } from "@/lib/money";
import { pageNumber, readParams, type SearchParams } from "@/lib/page";
import { getSettings } from "@/lib/settings";
import { inventoryValuation } from "@/lib/services/analytics/inventory";
import { listWarehouses, stockByAttribute, stockFacets, stockList, type StockView } from "@/lib/services/inventory-queries";

export const metadata = { title: "Inventory" };

const VIEWS = [
  { value: "instock", label: "In stock" },
  { value: "low", label: "Low stock" },
  { value: "out", label: "Out of stock" },
  { value: "damaged", label: "Has damaged units" },
];

export default async function StockPage({ searchParams }: { searchParams: SearchParams }) {
  const user = await requireUser("inventory.view");
  const params = await readParams(searchParams);
  const valuation = can(user.role, "inventory.valuation");
  const view = (VIEWS.some((v) => v.value === params.view) ? params.view : "all") as StockView;
  const filter = { q: params.q, color: params.color, size: params.size, warehouseId: params.warehouse && /^[0-9a-f-]{36}$/i.test(params.warehouse) ? params.warehouse : undefined, view };
  const [list, warehouses, facets, byColor, bySize, totals, inv, low] = await Promise.all([
    stockList({ ...filter, page: pageNumber(params), pageSize: 50 }),
    listWarehouses(false),
    stockFacets(),
    stockByAttribute("color", filter),
    stockByAttribute("size", filter),
    inventoryValuation(),
    getSettings("inventory"),
    stockList({ view: "low", page: 1, pageSize: 1 }),
  ]);
  const whColumns = filter.warehouseId ? [] : warehouses.length <= 5 ? warehouses : [];
  const mirrored = warehouses.filter((w) => w.type === "shopify_location");
  const qs = new URLSearchParams(Object.entries({ q: params.q, color: params.color, size: params.size, warehouse: filter.warehouseId, view: view === "all" ? undefined : view }).filter((e): e is [string, string] => !!e[1])).toString();

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <KpiCard label="Units on hand" value={formatNumber(totals.onHand)} hint={`${formatNumber(totals.available)} available to sell`} />
        <KpiCard label="Damaged" value={formatNumber(totals.damaged)} hint="On hand but not sellable" href={hrefWith("/inventory", {}, { view: "damaged" })} />
        {valuation ? (
          <KpiCard label="Stock value at cost" value={formatMYR(totals.value)} hint={totals.unitsWithoutCost ? `${formatNumber(totals.unitsWithoutCost)} units have no cost and are excluded` : `Retail value ${formatMYR(totals.retailValue)}`} href="/inventory/analysis" />
        ) : (
          <KpiCard label="Locations" value={warehouses.length} hint={`${mirrored.length} mirror Shopify`} href="/inventory/warehouses" />
        )}
        <KpiCard label="Low stock" value={formatNumber(low.total)} hint={`Available at or below reorder point (default ${inv.defaultReorderPoint})`} href={hrefWith("/inventory", {}, { view: "low" })} />
      </div>

      {mirrored.length > 0 && inv.shopifyStockMode === "mirror" && (
        <Notice tone="info">
          {mirrored.map((w) => w.name).join(", ")} mirror{mirrored.length === 1 ? "s" : ""} Shopify: quantities there come from Shopify and change in Shopify admin. ERP warehouses are managed here.
        </Notice>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <SearchBox basePath="/inventory" params={params} placeholder="Product, SKU or barcode" />
          <SelectFilter basePath="/inventory" params={params} name="view" label="Stock" options={VIEWS} />
          <SelectFilter basePath="/inventory" params={params} name="warehouse" label="Location" options={warehouses.map((w) => ({ value: w.id, label: w.name }))} />
          <SelectFilter basePath="/inventory" params={params} name="color" label="Colour" options={facets.colors.map((c) => ({ value: c, label: c === "—" ? "No colour" : c }))} />
          <SelectFilter basePath="/inventory" params={params} name="size" label="Size" options={facets.sizes.map((s) => ({ value: s, label: s === "—" ? "No size" : s }))} />
        </div>
        <ExportLinks href={`/api/inventory/export${qs ? `?${qs}` : ""}`} />
      </div>

      <div className="grid gap-5 lg:grid-cols-2">
        <Card>
          <CardHeader title="On hand by colour" description="Same filters as the table." />
          <CardBody>
            <BarList items={byColor.slice(0, 8).map((c) => ({ label: c.label === "—" ? "No colour" : c.label, value: c.onHand, href: hrefWith("/inventory", params, { color: c.label, page: null }), sub: `${formatNumber(c.available)} available · ${c.variants} variants` }))} format={(v) => `${formatNumber(v)} units`} emptyText="No stock matches." />
          </CardBody>
        </Card>
        <Card>
          <CardHeader title="On hand by size" description="Same filters as the table." />
          <CardBody>
            <BarList items={bySize.slice(0, 8).map((s) => ({ label: s.label === "—" ? "No size" : s.label, value: s.onHand, href: hrefWith("/inventory", params, { size: s.label, page: null }), sub: `${formatNumber(s.available)} available · ${s.variants} variants` }))} format={(v) => `${formatNumber(v)} units`} emptyText="No stock matches." />
          </CardBody>
        </Card>
      </div>

      <Card>
        <CardBody className="p-0">
          {list.rows.length === 0 ? (
            <EmptyState title="No variants match" description={params.q || params.color || params.size || view !== "all" ? "Try clearing a filter." : "Products and stock appear after the first Shopify sync, or when you add stock in an ERP warehouse."} />
          ) : (
            <>
              <Table>
                <thead>
                  <tr>
                    <th>Product</th>
                    <th>Colour</th>
                    <th>Size</th>
                    {whColumns.map((w) => (
                      <th key={w.id} className="r" title={`${w.name} (${w.code})`}>
                        <span className="ml-auto block max-w-[120px] truncate">{w.name}</span>
                      </th>
                    ))}
                    <th className="r">On hand</th>
                    <th className="r">Available</th>
                    <th className="r">Committed</th>
                    <th className="r">Damaged</th>
                    <th className="r">Incoming</th>
                    {valuation && <th className="r">Value</th>}
                  </tr>
                </thead>
                <tbody>
                  {list.rows.map((r) => {
                    const low = r.available <= r.reorderPoint;
                    return (
                      <tr key={r.id}>
                        <td className="min-w-[220px]">
                          <Link href={`/products/${r.productId}`} className="font-semibold hover:underline">
                            {r.product}
                          </Link>
                          <div className="text-[11.5px] text-mist">
                            {r.variant !== "Default Title" && !r.color && !r.size && <span>{r.variant} · </span>}
                            <Link href={`/inventory/movements?variant=${r.id}`} className="num hover:underline">
                              {r.sku ?? "No SKU"}
                            </Link>
                          </div>
                        </td>
                        <td>{r.color ?? <span className="text-mist">—</span>}</td>
                        <td>{r.size ?? <span className="text-mist">—</span>}</td>
                        {whColumns.map((w) => (
                          <td key={w.id} className="r num text-graphite">
                            {formatNumber(r.byWarehouse[w.id] ?? 0)}
                          </td>
                        ))}
                        <td className="r num font-semibold">{formatNumber(r.onHand)}</td>
                        <td className={low ? "r num font-semibold text-negative" : "r num"} title={low ? `At or below reorder point (${r.reorderPoint})` : undefined}>
                          {formatNumber(r.available)}
                        </td>
                        <td className="r num">{r.committed ? formatNumber(r.committed) : "—"}</td>
                        <td className={r.damaged ? "r num text-caution" : "r num"}>{r.damaged ? formatNumber(r.damaged) : "—"}</td>
                        <td className="r num">{r.incoming ? formatNumber(r.incoming) : "—"}</td>
                        {valuation && (
                          <td className="r num">
                            {r.unitCost == null ? <span className="text-[11.5px] text-caution">No cost</span> : formatMYR(r.unitCost * r.onHand)}
                          </td>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
              </Table>
              <Pagination base="/inventory" params={params} page={list.page} pageSize={list.pageSize} total={list.total} />
            </>
          )}
        </CardBody>
      </Card>
      <p className="text-[11.5px] text-mist">
        Colour and size are separate variant attributes, so stock can be filtered and summed by either. Available excludes committed, reserved and damaged units. Red available = at or below the variant&apos;s reorder point.
        {whColumns.length > 0 && " Location columns show on-hand units; hover a code for the name."}
      </p>
    </div>
  );
}
