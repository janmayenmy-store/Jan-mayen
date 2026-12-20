import { KpiCard } from "@/components/charts/kpi";
import { ExportLinks } from "@/components/export-links";
import { Button, Card, CardBody, CardHeader, EmptyState, Field, Input, Notice, Select, Table } from "@/components/ui";
import { requireUser } from "@/lib/auth/session";
import { formatDate, localDate } from "@/lib/dates";
import { ACC } from "@/lib/db/seed-data";
import { formatMYR, formatNumber } from "@/lib/money";
import { readParams, type SearchParams } from "@/lib/page";
import { listWarehouses } from "@/lib/services/inventory-queries";
import { stockValuationAt } from "@/lib/services/stock-valuation";

export const metadata = { title: "Stock valuation" };

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const ROW_LIMIT = 500;
const BASIS = { erp_avg_cost: "ERP average cost", shopify_unit_cost: "Shopify unit cost", missing: "No cost at the date" } as const;

export default async function StockValuationPage({ searchParams }: { searchParams: SearchParams }) {
  await requireUser("inventory.valuation");
  const params = await readParams(searchParams);
  const today = localDate();
  const asOf = params.asOf && DATE.test(params.asOf) ? params.asOf : today;
  const warehouses = await listWarehouses();
  const warehouse = warehouses.find((w) => w.id === params.warehouseId);
  const v = await stockValuationAt(asOf, { warehouseId: warehouse?.id });
  const qs = new URLSearchParams({ asOf, ...(warehouse ? { warehouseId: warehouse.id } : {}) }).toString();
  const unvaluedUnits = v.unvalued.reduce((t, l) => t + l.quantity, 0);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <form method="get" className="no-print flex flex-wrap items-end gap-3">
          <Field label="As at (end of day)">
            <Input type="date" name="asOf" defaultValue={asOf} max={today} />
          </Field>
          <Field label="Warehouse">
            <Select name="warehouseId" defaultValue={warehouse?.id ?? ""}>
              <option value="">All warehouses</option>
              {warehouses.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.name}
                  {w.isActive ? "" : " (inactive)"}
                </option>
              ))}
            </Select>
          </Field>
          <Button type="submit">Show</Button>
        </form>
        <ExportLinks href={`/api/inventory/valuation/export?${qs}`} />
      </div>

      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <KpiCard label="Units held" value={formatNumber(v.units)} />
        <KpiCard label="Stock value" value={formatMYR(v.total)} />
        {v.ledgerBalance === null ? (
          <KpiCard label={`Ledger ${ACC.inventory} Inventory`} value="All warehouses only" />
        ) : (
          <KpiCard label={`Ledger ${ACC.inventory} Inventory`} value={formatMYR(v.ledgerBalance)} />
        )}
        <KpiCard label="Valuation less ledger" value={v.difference === null ? "—" : formatMYR(v.difference)} />
      </div>

      {v.unvalued.length > 0 && (
        <Notice tone="caution" title={`${formatNumber(unvaluedUnits)} unit(s) have no cost at ${formatDate(asOf)}`}>
          {v.unvalued.length} line(s) are not valued because no unit cost was recorded for them on or before this date. Cost history starts when it was switched on; for earlier dates, value these from your own records. Nothing is estimated.
        </Notice>
      )}
      {v.negative.length > 0 && (
        <Notice tone="negative" title={`${v.negative.length} line(s) show negative stock`}>
          Negative quantities are not valued. Check the movements for these items: a sale or transfer was recorded before the stock it used.
        </Notice>
      )}
      {v.difference !== null && v.difference !== 0 && (
        <Notice tone="info" title="The valuation and the ledger differ">
          The balance sheet uses the ledger&apos;s {ACC.inventory} Inventory balance. Common causes: opening stock not posted to the ledger, Shopify stock differences not yet posted, and the unvalued lines above. The difference is shown, not adjusted.
        </Notice>
      )}

      {v.byWarehouse.length > 1 && (
        <Card>
          <CardHeader title="By warehouse" />
          <CardBody className="p-0">
            <Table>
              <thead>
                <tr>
                  <th>Warehouse</th>
                  <th className="r">Units</th>
                  <th className="r">Value</th>
                </tr>
              </thead>
              <tbody>
                {v.byWarehouse.map((w) => (
                  <tr key={w.warehouse}>
                    <td>{w.warehouse}</td>
                    <td className="r num">{formatNumber(w.units)}</td>
                    <td className="r num">{formatMYR(w.value)}</td>
                  </tr>
                ))}
              </tbody>
            </Table>
          </CardBody>
        </Card>
      )}

      <Card>
        <CardHeader
          title={`Stock at the end of ${formatDate(asOf)}${warehouse ? `, ${warehouse.name}` : ""}`}
          description="Units from the stock movement history; each line valued at the unit cost in force at that time (ERP weighted-average cost, else Shopify's unit cost), the same basis the ledger uses to cost a sale."
        />
        <CardBody className="p-0">
          {v.lines.length === 0 ? (
            <EmptyState title="No stock held at this date" description="No movements put stock into this warehouse on or before the date." />
          ) : (
            <>
              <Table>
                <thead>
                  <tr>
                    <th>Product</th>
                    <th>Colour</th>
                    <th>Size</th>
                    <th>SKU</th>
                    <th>Warehouse</th>
                    <th className="r">Units</th>
                    <th className="r">Unit cost</th>
                    <th className="r">Value</th>
                    <th>Cost basis</th>
                  </tr>
                </thead>
                <tbody>
                  {v.lines.slice(0, ROW_LIMIT).map((l) => (
                    <tr key={`${l.variantId}:${l.warehouse}`}>
                      <td>{l.product}</td>
                      <td>{l.color ?? <span className="text-mist">—</span>}</td>
                      <td>{l.size ?? <span className="text-mist">—</span>}</td>
                      <td className="whitespace-nowrap">{l.sku ?? <span className="text-mist">—</span>}</td>
                      <td>{l.warehouse}</td>
                      <td className={l.quantity < 0 ? "r num text-negative" : "r num"}>{formatNumber(l.quantity)}</td>
                      <td className="r num">{l.unitCost === null ? <span className="text-mist">—</span> : formatMYR(l.unitCost)}</td>
                      <td className="r num">{l.value === null ? <span className="text-mist">Not valued</span> : formatMYR(l.value)}</td>
                      <td className="whitespace-nowrap text-[12.5px] text-graphite">{l.quantity < 0 ? "Negative stock" : BASIS[l.costBasis]}</td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr className="font-semibold">
                    <td colSpan={5}>Total</td>
                    <td className="r num">{formatNumber(v.units)}</td>
                    <td />
                    <td className="r num">{formatMYR(v.total)}</td>
                    <td />
                  </tr>
                </tfoot>
              </Table>
              {v.lines.length > ROW_LIMIT && (
                <p className="border-t border-line px-5 py-3 text-[12.5px] text-graphite">
                  Showing the first {ROW_LIMIT} of {formatNumber(v.lines.length)} lines. The export has every line; the totals above include them all.
                </p>
              )}
            </>
          )}
        </CardBody>
      </Card>
    </div>
  );
}
