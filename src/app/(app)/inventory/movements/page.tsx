import Link from "next/link";
import { eq } from "drizzle-orm";
import { X } from "lucide-react";
import { ExportLinks } from "@/components/export-links";
import { PeriodFilter, SearchBox, SelectFilter } from "@/components/forms/filters";
import { Badge, Card, CardBody, EmptyState, Pagination, Table, hrefWith } from "@/components/ui";
import { requireUser } from "@/lib/auth/session";
import { can } from "@/lib/auth/rbac";
import { db, schema } from "@/lib/db";
import { formatDateTime, formatPeriod, parsePeriod } from "@/lib/dates";
import { formatMYR, formatNumber } from "@/lib/money";
import { pageNumber, readParams, type SearchParams } from "@/lib/page";
import { listMovements, listWarehouses, movementHref } from "@/lib/services/inventory-queries";
import { variantLabel } from "@/lib/services/purchasing-queries";
import { MOVEMENT_LABEL } from "../tones";

export const metadata = { title: "Stock movements" };

const uuid = (v?: string) => (v && /^[0-9a-f-]{36}$/i.test(v) ? v : undefined);

export default async function MovementsPage({ searchParams }: { searchParams: SearchParams }) {
  const user = await requireUser("inventory.view");
  const params = await readParams(searchParams);
  const productId = uuid(params.product);
  const variantId = uuid(params.variant);
  const period = parsePeriod(params, productId || variantId ? "ytd" : "30d");
  const warehouseId = uuid(params.warehouse);
  const [list, warehouses, scope] = await Promise.all([
    listMovements({ productId, variantId, warehouseId, type: params.type, q: params.q, from: period.start, to: period.end, page: pageNumber(params) }),
    listWarehouses(),
    variantId
      ? db().select({ label: variantLabel }).from(schema.variants).innerJoin(schema.products, eq(schema.products.id, schema.variants.productId)).where(eq(schema.variants.id, variantId)).then((r) => r[0]?.label)
      : productId
        ? db().select({ label: schema.products.title }).from(schema.products).where(eq(schema.products.id, productId)).then((r) => r[0]?.label)
        : Promise.resolve(undefined),
  ]);
  const valuation = can(user.role, "inventory.valuation");
  const exportQs = new URLSearchParams(Object.entries({ product: productId, warehouse: warehouseId, type: params.type, q: params.q, from: period.start, to: period.end }).filter((e): e is [string, string] => !!e[1])).toString();

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <PeriodFilter basePath="/inventory/movements" params={params} preset={period.preset} start={period.start} end={period.end} />
          <SearchBox basePath="/inventory/movements" params={params} placeholder="Product, SKU or reference" />
          <SelectFilter basePath="/inventory/movements" params={params} name="warehouse" label="Location" options={warehouses.map((w) => ({ value: w.id, label: w.name }))} />
          <SelectFilter basePath="/inventory/movements" params={params} name="type" label="Type" options={Object.entries(MOVEMENT_LABEL).map(([value, label]) => ({ value, label }))} />
        </div>
        <ExportLinks href={`/api/inventory/movements/export?${exportQs}`} formats={["csv", "xlsx"]} />
      </div>
      {scope && (
        <p className="flex items-center gap-2 text-[13px] text-graphite">
          Showing movements for <span className="font-semibold text-ink">{scope}</span>
          <Link href={hrefWith("/inventory/movements", params, { product: null, variant: null, page: null })} className="inline-flex items-center gap-1 rounded-full bg-fog px-2.5 py-1 text-[12px] font-medium hover:bg-line" aria-label="Show all products">
            <X size={12} aria-hidden /> Clear
          </Link>
        </p>
      )}
      <Card>
        <CardBody className="p-0">
          {list.rows.length === 0 ? (
            <EmptyState title="No movements" description={`Nothing recorded for ${formatPeriod(period)} with these filters.`} />
          ) : (
            <>
              <Table>
                <thead>
                  <tr>
                    <th>When</th>
                    <th>Product</th>
                    <th>Location</th>
                    <th>Type</th>
                    <th className="r">Qty</th>
                    <th className="r">On hand after</th>
                    {valuation && <th className="r">Unit cost</th>}
                    <th>Reference</th>
                    <th>By</th>
                  </tr>
                </thead>
                <tbody>
                  {list.rows.map((m) => {
                    const href = movementHref(m.referenceType, m.referenceId);
                    return (
                      <tr key={m.id}>
                        <td className="num min-w-[140px] text-[12.5px]">
                          {formatDateTime(m.date)}
                          <div className="text-[11px] text-mist">{m.movementNo}</div>
                        </td>
                        <td className="min-w-[210px]">
                          <Link href={hrefWith("/inventory/movements", params, { variant: m.variantId, product: null, page: null })} className="hover:underline">
                            {m.product}
                          </Link>
                          <div className="text-[11.5px] text-mist">
                            {m.variant !== "Default Title" ? `${m.variant} · ` : ""}
                            <span className="num">{m.sku ?? "No SKU"}</span>
                          </div>
                        </td>
                        <td className="text-[12.5px]">{m.warehouse}</td>
                        <td>
                          <span className="text-[12.5px]">{MOVEMENT_LABEL[m.type] ?? m.type}</span>
                          {m.pushStatus === "failed" && (
                            <div>
                              <Badge tone="negative">Shopify push failed</Badge>
                            </div>
                          )}
                          {m.pushStatus === "pending" && (
                            <div>
                              <Badge tone="caution">Push pending</Badge>
                            </div>
                          )}
                        </td>
                        <td className={m.quantity > 0 ? "r num font-semibold text-positive" : m.quantity < 0 ? "r num font-semibold text-negative" : "r num"}>
                          {m.quantity > 0 ? "+" : ""}
                          {formatNumber(m.quantity)}
                          {m.damagedDelta !== 0 && <div className="text-[11px] font-normal text-caution">{m.damagedDelta > 0 ? "+" : ""}{m.damagedDelta} damaged</div>}
                        </td>
                        <td className="r num">{m.onHandAfter == null ? "—" : formatNumber(m.onHandAfter)}</td>
                        {valuation && <td className="r num">{m.unitCost == null ? "—" : formatMYR(m.unitCost)}</td>}
                        <td className="text-[12.5px]">
                          {href ? (
                            <Link href={href} className="num hover:underline">
                              {m.referenceNo ?? "Open"}
                            </Link>
                          ) : (
                            <span className="num">{m.referenceNo ?? "—"}</span>
                          )}
                          {m.note && <div className="max-w-[240px] truncate text-[11.5px] text-mist" title={m.note}>{m.note}</div>}
                        </td>
                        <td className="text-[12.5px]">{m.user ?? <span className="text-mist">{m.source === "shopify" ? "Shopify" : "System"}</span>}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </Table>
              <Pagination base="/inventory/movements" params={params} page={list.page} pageSize={list.pageSize} total={list.total} />
            </>
          )}
        </CardBody>
      </Card>
    </div>
  );
}
