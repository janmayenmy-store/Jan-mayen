import Link from "next/link";
import { PeriodFilter, SearchBox, SelectFilter } from "@/components/forms/filters";
import { Badge, Card, CardBody, EmptyState, PageHeader, Pagination, Table, Tabs, hrefWith } from "@/components/ui";
import { requireUser } from "@/lib/auth/session";
import { can } from "@/lib/auth/rbac";
import { formatPeriod, parsePeriod } from "@/lib/dates";
import { formatMYR, formatNumber, formatPct } from "@/lib/money";
import { pageNumber, readParams, type SearchParams } from "@/lib/page";
import { collectionNames, listProducts } from "@/lib/services/products";
import { productInsights } from "@/lib/services/analytics/products";

export const metadata = { title: "Products" };
const PAGE = 50;

export default async function ProductsPage({ searchParams }: { searchParams: SearchParams }) {
  const user = await requireUser("products.view");
  const params = await readParams(searchParams);
  const view = params.view === "insights" ? "insights" : "catalogue";
  const fin = can(user.role, "dashboard.financials");
  const tabs = [
    { id: "catalogue", label: "Catalogue", href: hrefWith("/products", params, { view: null, page: null }) },
    ...(can(user.role, "sales.view") ? [{ id: "insights", label: "Performance & recommendations", href: hrefWith("/products", params, { view: "insights", page: null }) }] : []),
  ];

  if (view === "insights" && can(user.role, "sales.view")) {
    const period = parsePeriod(params, "30d");
    const rows = await productInsights(period, 300);
    return (
      <>
        <PageHeader title="Products" description="Product and collection intelligence from sales, returns, discounts and stock." actions={<PeriodFilter basePath="/products" params={params} preset={period.preset} start={period.start} end={period.end} />} />
        <Tabs tabs={tabs} active={view} />
        <Card>
          <CardBody className="overflow-x-auto p-0">
            {rows.length === 0 ? (
              <EmptyState title="No products" />
            ) : (
              <Table>
                <thead>
                  <tr>
                    <th>Product</th>
                    <th className="r">Units</th>
                    <th className="r">Net sales</th>
                    {fin && <th className="r">Margin</th>}
                    <th className="r">On hand</th>
                    <th className="r">Sell-through</th>
                    <th className="r">Days of cover</th>
                    <th className="r">Return rate</th>
                    <th className="r">Disc. rate</th>
                    <th className="r">Age (days)</th>
                    <th>Recommendations</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={r.productId}>
                      <td>
                        <Link href={`/products/${r.productId}`} className="hover:underline">
                          {r.label}
                        </Link>
                      </td>
                      <td className="r">{formatNumber(r.units)}</td>
                      <td className="r">{formatMYR(r.netSales)}</td>
                      {fin && <td className="r">{formatPct(r.grossMargin)}</td>}
                      <td className="r">{formatNumber(r.onHand)}</td>
                      <td className="r">{formatPct(r.sellThrough)}</td>
                      <td className="r">{r.daysOfCover === null ? "—" : formatNumber(Math.round(r.daysOfCover))}</td>
                      <td className="r">{formatPct(r.returnRate)}</td>
                      <td className="r">{formatPct(r.discountRate)}</td>
                      <td className="r">{r.ageDays ?? "—"}</td>
                      <td className="min-w-[220px] text-[12px] text-graphite">{r.recommendations.length ? r.recommendations.join(" · ") : <span className="text-mist">—</span>}</td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            )}
          </CardBody>
        </Card>
        <p className="mt-3 text-[11.5px] text-mist">
          {formatPeriod(period)}. Sell-through = units sold ÷ (sold + on hand). Days of cover = on hand ÷ average daily units sold. Recommendations are fixed rules applied to these figures, not forecasts. Sales by collection,
          size and colour are on the Sales page.
        </p>
      </>
    );
  }

  const page = pageNumber(params);
  const [{ rows, total }, collections] = await Promise.all([listProducts({ q: params.q, status: params.status, collection: params.collection }, { limit: PAGE, offset: (page - 1) * PAGE }), collectionNames()]);
  return (
    <>
      <PageHeader title="Products" description="Synced from Shopify. Titles, prices, images and descriptions are edited in Shopify; planning fields (reorder points, suppliers, season, reporting collection) are edited here." />
      <Tabs tabs={tabs} active={view} />
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <SearchBox basePath="/products" params={params} placeholder="Title, SKU or barcode" />
        <SelectFilter basePath="/products" params={params} name="status" label="Status" options={[{ value: "active", label: "Active" }, { value: "draft", label: "Draft" }, { value: "archived", label: "Archived" }]} />
        {collections.length > 0 && <SelectFilter basePath="/products" params={params} name="collection" label="Collection" options={collections.map((c) => ({ value: c, label: c }))} />}
      </div>
      <Card>
        <CardBody className="overflow-x-auto p-0">
          {rows.length === 0 ? (
            <EmptyState title="No products" description="Products appear after the Shopify sync." />
          ) : (
            <Table>
              <thead>
                <tr>
                  <th>Product</th>
                  <th>Collection</th>
                  <th>Status</th>
                  <th className="r">Variants</th>
                  <th className="r">Price</th>
                  <th className="r">On hand</th>
                  <th className="r">Available</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((p) => (
                  <tr key={p.id}>
                    <td>
                      <Link href={`/products/${p.id}`} className="flex items-center gap-3 hover:underline">
                        {p.imageUrl ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img src={p.imageUrl} alt="" className="h-10 w-10 shrink-0 rounded object-cover" loading="lazy" />
                        ) : (
                          <span className="h-10 w-10 shrink-0 rounded bg-fog" />
                        )}
                        <span>
                          {p.title}
                          {p.missingCost > 0 && (
                            <span className="ml-2">
                              <Badge tone="caution">{p.missingCost} without cost</Badge>
                            </span>
                          )}
                        </span>
                      </Link>
                    </td>
                    <td>{p.collectionName ?? "—"}</td>
                    <td>
                      <Badge tone={p.status === "ACTIVE" ? "positive" : "neutral"}>{p.status.toLowerCase()}</Badge>
                    </td>
                    <td className="r">{p.variants}</td>
                    <td className="r whitespace-nowrap">{p.minPrice === null ? "—" : p.minPrice === p.maxPrice ? formatMYR(p.minPrice) : `${formatMYR(p.minPrice)} – ${formatMYR(p.maxPrice)}`}</td>
                    <td className="r">{formatNumber(p.onHand)}</td>
                    <td className="r">{formatNumber(p.available)}</td>
                  </tr>
                ))}
              </tbody>
            </Table>
          )}
          <Pagination base="/products" params={params} page={page} pageSize={PAGE} total={total} />
        </CardBody>
      </Card>
    </>
  );
}
