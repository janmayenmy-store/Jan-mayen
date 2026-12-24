import Link from "next/link";
import { asc, eq, or } from "drizzle-orm";
import { Plus } from "lucide-react";
import { DepreciationRunForm } from "@/components/accounting/depreciation-run-form";
import { ActionButton } from "@/components/forms/action-button";
import { EntityForm } from "@/components/forms/entity-form";
import { ExportLinks } from "@/components/export-links";
import { SelectFilter } from "@/components/forms/filters";
import { Badge, Card, CardBody, CardHeader, EmptyState, LinkButton, Notice, Stat, Table } from "@/components/ui";
import { can } from "@/lib/auth/rbac";
import { requireUser } from "@/lib/auth/session";
import { db, schema } from "@/lib/db";
import { formatDate, localDate } from "@/lib/dates";
import { formatMYR, fromSen, sumSen } from "@/lib/money";
import { readParams, type SearchParams } from "@/lib/page";
import { taxYearOptions } from "@/lib/services/tax-computation";
import { firstOfMonth, monthLabel } from "@/lib/services/fixed-assets";
import { assetCategoryOptions, depreciationRuns, listAssets, unregisteredInvoiceLines } from "@/lib/services/fixed-assets-queries";

export const metadata = { title: "Fixed assets" };

const STATUS: Record<string, { label: string; tone: "positive" | "neutral" | "caution" }> = {
  active: { label: "In use", tone: "positive" },
  disposed: { label: "Disposed", tone: "neutral" },
  cancelled: { label: "Cancelled", tone: "caution" },
};

export default async function FixedAssetsPage({ searchParams }: { searchParams: SearchParams }) {
  const user = await requireUser("accounting.view");
  const manage = can(user.role, "accounting.manage");
  const params = await readParams(searchParams);
  const status = params.status ?? "active";
  const [assets, categories, runs, unregistered, accountRows] = await Promise.all([
    listAssets({ status, categoryId: params.category }),
    assetCategoryOptions(true),
    depreciationRuns(12),
    unregisteredInvoiceLines(),
    db()
      .select({ code: schema.accounts.code, name: schema.accounts.name, type: schema.accounts.type, subtype: schema.accounts.subtype })
      .from(schema.accounts)
      .where(or(eq(schema.accounts.subtype, "fixed_asset"), eq(schema.accounts.type, "expense")))
      .orderBy(asc(schema.accounts.code)),
  ]);
  const lastYearEnd = (await taxYearOptions()).year?.end;
  const held = status === "active" ? assets : (await listAssets({ status: "active" }));
  const totals = { cost: sumSen(held.map((a) => a.cost)), accumulated: sumSen(held.map((a) => a.accumulated)) };
  const today = localDate();
  const latestPosted = runs.runs.find((r) => r.status === "posted");
  const fixedAccounts = accountRows.filter((a) => a.subtype === "fixed_asset").map((a) => ({ value: a.code, label: `${a.code} ${a.name}` }));
  const expenseAccounts = accountRows.filter((a) => a.type === "expense").map((a) => ({ value: a.code, label: `${a.code} ${a.name}` }));

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <SelectFilter
            basePath="/accounting/assets"
            params={{ ...params, status }}
            name="status"
            label="Status"
            options={[
              { value: "active", label: "In use" },
              { value: "disposed", label: "Disposed" },
              { value: "cancelled", label: "Cancelled" },
              { value: "all", label: "All" },
            ]}
          />
          <SelectFilter basePath="/accounting/assets" params={params} name="category" label="Category" emptyLabel="All categories" options={categories.map((c) => ({ value: c.id, label: c.name }))} />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {lastYearEnd && <ExportLinks href={`/api/accounting/assets/schedule?yearEnd=${lastYearEnd}`} formats={["xlsx", "pdf"]} label={`Schedule FY ${lastYearEnd.slice(0, 4)}`} />}
          {manage && (
            <LinkButton href="/accounting/assets/new" variant="primary">
              <Plus size={15} aria-hidden /> Register asset
            </LinkButton>
          )}
        </div>
      </div>

      <Card>
        <CardBody className="grid gap-6 sm:grid-cols-4">
          <Stat label="Assets in use" value={held.length} />
          <Stat label="Cost" value={formatMYR(fromSen(totals.cost))} />
          <Stat label="Accumulated depreciation" value={formatMYR(fromSen(totals.accumulated))} />
          <Stat label="Net book value" value={formatMYR(fromSen(totals.cost - totals.accumulated))} sub="Management figures; capital allowances for tax are worked out separately" />
        </CardBody>
      </Card>

      {unregistered.length > 0 && (
        <Card>
          <CardHeader
            title="Bought on supplier invoices, not yet in the register"
            description="These invoice lines were posted to a fixed-asset account. Register each one so it is depreciated; until then the asset reconciliation lists them as a timing item."
          />
          <CardBody className="p-0">
            <Table>
              <thead>
                <tr>
                  <th>Invoice</th>
                  <th>Line</th>
                  <th className="r">Amount (MYR)</th>
                  <th aria-label="Actions" />
                </tr>
              </thead>
              <tbody>
                {unregistered.map((l) => (
                  <tr key={l.lineId}>
                    <td>
                      <Link href={`/purchasing/invoices/${l.invoiceId}`} className="num font-semibold hover:underline">
                        {l.internalNo}
                      </Link>
                      <div className="text-[11.5px] text-mist">
                        {l.supplier} · {l.supplierInvoiceNo} · {formatDate(l.invoiceDate)}
                      </div>
                    </td>
                    <td>
                      {l.description}
                      <div className="text-[11.5px] text-mist">Account {l.accountCode}</div>
                    </td>
                    <td className="r num">{formatMYR(fromSen(l.amountSen))}</td>
                    <td className="r">
                      {manage && (
                        <LinkButton href={`/accounting/assets/new?line=${l.lineId}`} size="sm">
                          Register
                        </LinkButton>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </Table>
          </CardBody>
        </Card>
      )}

      <div className="grid gap-6 xl:grid-cols-3">
        <Card className="xl:col-span-2">
          <CardHeader title="Register" description="Straight-line, monthly. An asset is depreciated from the month it starts through the month it is disposed of." />
          <CardBody className="p-0">
            {assets.length === 0 ? (
              <EmptyState
                title="No assets"
                description="Register equipment, furniture, computers and fit-out that the business keeps for more than a year. Stock for sale is inventory, not a fixed asset."
              />
            ) : (
              <Table>
                <thead>
                  <tr>
                    <th>Asset</th>
                    <th>Category</th>
                    <th className="r">Cost</th>
                    <th className="r">Accumulated</th>
                    <th className="r">Net book value</th>
                  </tr>
                </thead>
                <tbody>
                  {assets.map((a) => (
                    <tr key={a.id} className={a.status === "active" ? undefined : "opacity-70"}>
                      <td className="min-w-[220px]">
                        <div className="flex items-center gap-2">
                          <Link href={`/accounting/assets/${a.id}`} className="num font-semibold hover:underline">
                            {a.assetNo}
                          </Link>
                          {a.status !== "active" && <Badge tone={STATUS[a.status].tone}>{STATUS[a.status].label}</Badge>}
                          {a.fullyDepreciated && <Badge tone="info">Fully depreciated</Badge>}
                        </div>
                        <div className="text-[12.5px] text-graphite">{a.name}</div>
                        <div className="text-[11.5px] text-mist">
                          Acquired {formatDate(a.acquisitionDate)}
                          {a.disposalDate ? ` · disposed ${formatDate(a.disposalDate)}` : ""}
                        </div>
                      </td>
                      <td>{a.category}</td>
                      <td className="r num">{formatMYR(a.cost)}</td>
                      <td className="r num">{a.status === "active" ? formatMYR(a.accumulated) : "—"}</td>
                      <td className="r num">{a.status === "active" ? formatMYR(a.nbv) : "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            )}
          </CardBody>
        </Card>

        <div className="space-y-6">
          <Card>
            <CardHeader title="Monthly depreciation" description="One entry per month, dated its last day: Dr depreciation expense, Cr accumulated depreciation. Assets registered late catch up their missed months in the next run." />
            <CardBody className="space-y-4">
              {manage && <DepreciationRunForm next={runs.next} current={firstOfMonth(today)} />}
              {runs.runs.length === 0 ? (
                <p className="text-[12.5px] text-mist">No runs yet.</p>
              ) : (
                <Table>
                  <thead>
                    <tr>
                      <th>Month</th>
                      <th className="r">Charge</th>
                      <th aria-label="Actions" />
                    </tr>
                  </thead>
                  <tbody>
                    {runs.runs.map((r) => (
                      <tr key={r.id} className={r.status === "reversed" ? "opacity-60" : undefined}>
                        <td>
                          {monthLabel(r.period)}
                          {r.status === "reversed" && (
                            <Badge tone="neutral" className="ml-2">
                              Reversed
                            </Badge>
                          )}
                          <div className="text-[11.5px] text-mist">
                            {r.assets} asset{r.assets === 1 ? "" : "s"}
                            {r.entry_no ? ` · ${r.entry_no}` : ""}
                            {r.created_by ? ` · ${r.created_by}` : ""}
                          </div>
                        </td>
                        <td className="r num">{formatMYR(r.total)}</td>
                        <td className="r">
                          {manage && r.id === latestPosted?.id && (
                            <ActionButton
                              url={`/api/accounting/assets/depreciation/${r.id}/reverse`}
                              prompt={`Reverse the ${monthLabel(r.period)} run? Its entry is reversed and the month can be run again. Give a reason:`}
                              size="sm"
                              variant="ghost"
                            >
                              Reverse
                            </ActionButton>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </Table>
              )}
            </CardBody>
          </Card>
        </div>
      </div>

      <Card>
        <CardHeader title="Categories" description="Each category sets the accounts an asset posts to and its default useful life. Lives are management estimates; confirm them with your accountant." />
        <CardBody className="space-y-4">
          <Table>
            <thead>
              <tr>
                <th>Category</th>
                <th>Cost / accumulated / expense</th>
                <th className="r">Default life</th>
                <th className="r">In use</th>
                <th aria-label="Actions" />
              </tr>
            </thead>
            <tbody>
              {categories.map((c) => (
                <tr key={c.id} className={c.is_active ? undefined : "opacity-60"}>
                  <td>
                    {c.name}
                    {!c.is_active && (
                      <Badge tone="neutral" className="ml-2">
                        Not in use
                      </Badge>
                    )}
                  </td>
                  <td className="num">
                    {c.cost} / {c.accumulated} / {c.expense}
                  </td>
                  <td className="r num whitespace-nowrap">{c.life} months</td>
                  <td className="r num">{c.assets}</td>
                  <td className="r whitespace-nowrap">
                    {manage && (
                      <>
                        <ActionButton
                          url={`/api/accounting/assets/categories/${c.id}`}
                          method="PATCH"
                          prompt={`Default useful life in months for new ${c.name} assets (assets already registered keep theirs):`}
                          promptField="defaultLifeMonths"
                          size="sm"
                          variant="ghost"
                        >
                          Change life
                        </ActionButton>
                        <ActionButton url={`/api/accounting/assets/categories/${c.id}`} method="PATCH" body={{ isActive: !c.is_active }} size="sm" variant="ghost">
                          {c.is_active ? "Retire" : "Restore"}
                        </ActionButton>
                      </>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </Table>
          {categories.length === 0 && (
            <Notice tone="caution" title="No categories yet">
              Run the database seed, or add a category below.
            </Notice>
          )}
          {manage && (
            <details className="rounded-xl border border-line p-3">
              <summary className="cursor-pointer text-[13px] font-medium text-ink">Add a category</summary>
              <div className="mt-3">
                <EntityForm
                  url="/api/accounting/assets/categories"
                  submitLabel="Add category"
                  columns={2}
                  initial={{ costAccountCode: "1500", accumulatedAccountCode: "1510", expenseAccountCode: "6640", defaultLifeMonths: 60 }}
                  fields={[
                    { name: "name", label: "Name", required: true, placeholder: "e.g. Motor vehicles" },
                    { name: "costAccountCode", label: "Cost account", type: "select", required: true, options: fixedAccounts },
                    { name: "accumulatedAccountCode", label: "Accumulated depreciation account", type: "select", required: true, options: fixedAccounts },
                    { name: "expenseAccountCode", label: "Depreciation expense account", type: "select", required: true, options: expenseAccounts },
                    { name: "defaultLifeMonths", label: "Default useful life (months)", type: "number", required: true, min: 1, max: 600 },
                  ]}
                />
              </div>
            </details>
          )}
        </CardBody>
      </Card>
    </div>
  );
}
