import Link from "next/link";
import { EntityForm, type FieldDef } from "@/components/forms/entity-form";
import { RateSetForm, TreatmentsForm } from "@/components/accounting/tax-forms";
import { Badge, Card, CardBody, CardHeader, EmptyState, LinkButton, Notice, Table } from "@/components/ui";
import { can } from "@/lib/auth/rbac";
import { requireUser } from "@/lib/auth/session";
import { formatDate, formatDateTime, formatPeriod } from "@/lib/dates";
import { formatMYR } from "@/lib/money";
import { readParams, type SearchParams } from "@/lib/page";
import {
  EXPENSE_TREATMENTS,
  INCOME_TREATMENTS,
  RATE_PRESETS,
  TREATMENT_LABELS,
  accountTreatments,
  assetTaxValues,
  categoryAllowances,
  listRateSets,
  taxYearOptions,
} from "@/lib/services/tax-computation";

export const metadata = { title: "Tax settings" };

const pct = (v: string | number | null) => (v === null ? "—" : `${Number(v)}%`);
const bandsText = (bands: { upTo: number | null; ratePct: number }[]) =>
  bands.map((b) => `${b.ratePct}%${b.upTo === null ? "" : ` to RM ${b.upTo.toLocaleString("en-MY")}`}`).join(", ") + (bands.length > 1 ? " above" : "");

const CATEGORY_FIELDS: FieldDef[] = [
  { name: "caInitialPct", label: "Initial allowance (%)", type: "number", step: "0.01", min: 0, max: 100, hint: "0 if there is none" },
  { name: "caAnnualPct", label: "Annual allowance (%)", type: "number", step: "0.01", min: 0, max: 100 },
  { name: "caQeCap", label: "Most qualifying expenditure per asset (RM)", type: "money", hint: "Only for a restricted class, such as some motor cars; leave empty otherwise", span: 2 },
];

const ASSET_FIELDS: FieldDef[] = [
  { name: "taxResidualBf", label: "Residual expenditure brought forward (RM)", type: "money", hint: "From the tax agent's last computation; only for an asset bought before the first computation made in the ERP" },
  { name: "taxSmallValue", label: "Claim as a small value asset", type: "checkbox", hint: "100% in the year of purchase, within the year's limits; not for assets on hire purchase or with a life of two years or less" },
];

export default async function TaxSettingsPage({ searchParams }: { searchParams: SearchParams }) {
  const user = await requireUser("accounting.view");
  const params = await readParams(searchParams);
  const mayManage = can(user.role, "accounting.manage");
  const mayConfirmRates = can(user.role, "accounting.lock");
  const { year } = await taxYearOptions(params.yearEnd);
  const [rateSets, accounts, categories, assets] = await Promise.all([listRateSets(), accountTreatments(year?.end), categoryAllowances(), assetTaxValues()]);
  const editingRates = params.ya ? rateSets.find((r) => String(r.yearOfAssessment) === params.ya) : undefined;
  const editingCategory = mayManage && params.category ? categories.find((c) => c.id === params.category) : undefined;
  const editingAsset = mayManage && params.asset ? assets.find((a) => a.id === params.asset) : undefined;
  const yearLabel = year ? `FY ${year.end.slice(0, 4)}` : "the year";
  const base = `/accounting/year-end/tax/settings${year ? `?yearEnd=${year.end}` : ""}`;
  const withParam = (k: string, v: string) => `${base}${base.includes("?") ? "&" : "?"}${k}=${v}`;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <p className="max-w-3xl text-[13px] text-graphite">
          What the tax computation works from. The ERP supplies no rates of its own: each figure here is entered and confirmed by a person, normally on the tax agent&rsquo;s advice, and kept with who confirmed it.
        </p>
        <LinkButton href={`/accounting/year-end/tax${year ? `?yearEnd=${year.end}` : ""}`}>Back to the computation</LinkButton>
      </div>

      <Card id="rates">
        <CardHeader title="Income tax rates" description="Chargeable income bands for each year of assessment, and the small value asset limits." />
        <CardBody className="space-y-5">
          {rateSets.length === 0 ? (
            <EmptyState title="No rates confirmed yet" description="Add the rates for each year of assessment you compute tax for." />
          ) : (
            <Table>
              <thead>
                <tr>
                  <th>YA</th>
                  <th>Bands</th>
                  <th className="r">Small value asset, each</th>
                  <th className="r">Small value assets, a year</th>
                  <th>Source</th>
                  <th>Confirmed</th>
                  {mayConfirmRates && <th />}
                </tr>
              </thead>
              <tbody>
                {rateSets.map((r) => (
                  <tr key={r.id}>
                    <td className="num font-semibold">{r.yearOfAssessment}</td>
                    <td className="text-[12.5px]">{bandsText(r.bands)}</td>
                    <td className="r num">{r.smallValueMax === null ? "No limit" : formatMYR(r.smallValueMax)}</td>
                    <td className="r num">{r.smallValueCap === null ? "No limit" : formatMYR(r.smallValueCap)}</td>
                    <td className="max-w-[360px] text-[11.5px] text-graphite">
                      <details>
                        <summary className="cursor-pointer list-none">
                          <span className="line-clamp-2">{r.source}</span>
                          <span className="font-semibold text-ink">Show the full source</span>
                        </summary>
                        <p className="mt-1 whitespace-pre-wrap">{r.source}</p>
                      </details>
                    </td>
                    <td className="text-[12px]">
                      {r.confirmedBy ?? "—"}
                      <span className="block text-[11px] text-mist">{formatDateTime(r.confirmedAt)}</span>
                    </td>
                    {mayConfirmRates && (
                      <td className="r">
                        <Link href={`${withParam("ya", String(r.yearOfAssessment))}#rates`} className="text-[12.5px] font-semibold text-ink hover:underline">
                          Edit
                        </Link>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </Table>
          )}
          <Notice tone="info" title="Where the starting figures come from">
            The ERP&rsquo;s starting figures were checked against LHDN&rsquo;s own publications: Public Ruling 8/2022 (LLP rates from YA 2020), the &ldquo;Tax Rate of Company&rdquo; page (company rates for YA 2023–2024) and Public Ruling 4/2026 (small value assets). No
            LHDN page checked lists rates for YA 2025 or later, so confirm every year&rsquo;s rates with the tax agent before saving them.
          </Notice>
          {mayConfirmRates ? (
            <div>
              <h3 className="mb-3 text-[13px] font-semibold text-ink">{editingRates ? `Change the rates for YA ${editingRates.yearOfAssessment}` : "Add rates for a year of assessment"}</h3>
              <RateSetForm
                key={editingRates?.id ?? "new"}
                presets={RATE_PRESETS}
                initial={
                  editingRates
                    ? {
                        yearOfAssessment: editingRates.yearOfAssessment,
                        bands: editingRates.bands,
                        smallValueMax: editingRates.smallValueMax === null ? null : Number(editingRates.smallValueMax),
                        smallValueCap: editingRates.smallValueCap === null ? null : Number(editingRates.smallValueCap),
                        source: editingRates.source,
                      }
                    : null
                }
              />
            </div>
          ) : (
            <p className="text-[12px] text-mist">A Finance Manager, a Director or the Super Administrator confirms the rates.</p>
          )}
        </CardBody>
      </Card>

      <Card id="treatments">
        <CardHeader
          title="Tax treatment of accounts"
          description={`How each income and expense account is treated. Depreciation and disposal gains or losses posted by the fixed-asset register, and tax expense, are adjusted automatically. Amounts are for ${year ? formatPeriod(year) : "the selected year"}.`}
        />
        <CardBody>
          {mayManage ? (
            <TreatmentsForm
              yearLabel={yearLabel}
              expenseOptions={EXPENSE_TREATMENTS}
              incomeOptions={INCOME_TREATMENTS}
              accounts={accounts.map((a) => ({
                code: a.code,
                name: a.name,
                type: a.type,
                automatic: a.automatic,
                treatment: a.treatment,
                deductiblePct: a.deductiblePct,
                note: a.note,
                residual: a.residualSen / 100,
                register: a.registerSen / 100,
                updatedBy: a.updatedBy,
              }))}
            />
          ) : (
            <Table>
              <thead>
                <tr>
                  <th>Account</th>
                  <th>Treatment</th>
                  <th>Note</th>
                </tr>
              </thead>
              <tbody>
                {accounts
                  .filter((a) => a.treatment || a.automatic)
                  .map((a) => (
                    <tr key={a.code}>
                      <td>
                        <span className="num font-semibold">{a.code}</span> {a.name}
                      </td>
                      <td>{a.automatic ? "Added back automatically" : a.treatment === "partly_deductible" ? `${Number(a.deductiblePct)}% deductible` : TREATMENT_LABELS[a.treatment!]}</td>
                      <td className="text-[12.5px]">{a.note}</td>
                    </tr>
                  ))}
              </tbody>
            </Table>
          )}
        </CardBody>
      </Card>

      <Card id="allowances">
        <CardHeader title="Capital allowance rates" description="Initial and annual allowance for each asset category, as confirmed with the tax agent. A category with assets in use needs rates before the computation can be finalised." />
        <CardBody className="space-y-5 p-0">
          <Table>
            <thead>
              <tr>
                <th>Category</th>
                <th className="r">Initial allowance</th>
                <th className="r">Annual allowance</th>
                <th className="r">Most qualifying expenditure</th>
                <th className="r">Assets in use</th>
                {mayManage && <th />}
              </tr>
            </thead>
            <tbody>
              {categories.map((c) => (
                <tr key={c.id}>
                  <td className="font-semibold">
                    {c.name}
                    {!c.isActive && (
                      <Badge tone="neutral" className="ml-2">
                        Inactive
                      </Badge>
                    )}
                  </td>
                  <td className="r num">{c.caInitialPct === null ? <Badge tone={c.assets ? "negative" : "neutral"}>Not set</Badge> : pct(c.caInitialPct)}</td>
                  <td className="r num">{c.caAnnualPct === null ? "" : pct(c.caAnnualPct)}</td>
                  <td className="r num">{c.caQeCap === null ? <span className="text-mist">No cap</span> : formatMYR(c.caQeCap)}</td>
                  <td className="r num">{c.assets}</td>
                  {mayManage && (
                    <td className="r">
                      <Link href={`${withParam("category", c.id)}#allowances`} className="text-[12.5px] font-semibold text-ink hover:underline">
                        Edit
                      </Link>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </Table>
          {editingCategory && (
            <div className="border-t border-line px-5 pb-5 pt-4">
              <h3 className="mb-3 text-[13px] font-semibold text-ink">{editingCategory.name}</h3>
              <EntityForm
                key={editingCategory.id}
                url={`/api/accounting/tax/categories/${editingCategory.id}`}
                fields={CATEGORY_FIELDS}
                initial={{
                  caInitialPct: editingCategory.caInitialPct === null ? "" : Number(editingCategory.caInitialPct),
                  caAnnualPct: editingCategory.caAnnualPct === null ? "" : Number(editingCategory.caAnnualPct),
                  caQeCap: editingCategory.caQeCap ?? "",
                }}
                submitLabel="Save rates"
              />
            </div>
          )}
        </CardBody>
      </Card>

      <Card id="assets">
        <CardHeader title="Tax values of assets" description="Residual expenditure brought forward is needed only for assets bought before the first tax computation made in the ERP; later years carry it forward themselves." />
        <CardBody className="space-y-5 p-0">
          {assets.length === 0 ? (
            <CardBody>
              <EmptyState title="No assets in the register" description="Assets added under Accounting → Fixed assets appear here." />
            </CardBody>
          ) : (
            <Table>
              <thead>
                <tr>
                  <th>Asset</th>
                  <th>Acquired</th>
                  <th className="r">Cost</th>
                  <th className="r">Residual b/f</th>
                  <th>Small value asset</th>
                  {mayManage && <th />}
                </tr>
              </thead>
              <tbody>
                {assets.map((a) => (
                  <tr key={a.id}>
                    <td>
                      <Link href={`/accounting/assets/${a.id}`} className="font-semibold hover:underline">
                        {a.assetNo}
                      </Link>{" "}
                      {a.name}
                      <span className="block text-[11.5px] text-mist">
                        {a.category}
                        {a.disposalDate ? ` · disposed of ${formatDate(a.disposalDate)}` : ""}
                      </span>
                    </td>
                    <td className="num">{formatDate(a.acquisitionDate)}</td>
                    <td className="r num">{formatMYR(a.cost)}</td>
                    <td className="r num">{a.taxResidualBf === null ? <span className="text-mist">—</span> : formatMYR(a.taxResidualBf)}</td>
                    <td>{a.taxSmallValue ? <Badge tone="info">Claimed</Badge> : <span className="text-mist">No</span>}</td>
                    {mayManage && (
                      <td className="r">
                        <Link href={`${withParam("asset", a.id)}#assets`} className="text-[12.5px] font-semibold text-ink hover:underline">
                          Edit
                        </Link>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </Table>
          )}
          {editingAsset && (
            <div className="border-t border-line px-5 pb-5 pt-4">
              <h3 className="mb-3 text-[13px] font-semibold text-ink">
                {editingAsset.assetNo} {editingAsset.name}
              </h3>
              <EntityForm
                key={editingAsset.id}
                url={`/api/accounting/assets/${editingAsset.id}/tax`}
                fields={ASSET_FIELDS}
                initial={{ taxResidualBf: editingAsset.taxResidualBf ?? "", taxSmallValue: editingAsset.taxSmallValue }}
                submitLabel="Save tax values"
              />
            </div>
          )}
        </CardBody>
      </Card>
    </div>
  );
}
