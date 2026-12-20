import Link from "next/link";
import { EntityForm } from "@/components/forms/entity-form";
import { Card, CardBody, CardHeader, Notice } from "@/components/ui";
import { requireUser } from "@/lib/auth/session";
import { formatDate, localDate } from "@/lib/dates";
import { formatMYR, fromSen } from "@/lib/money";
import { readParams, type SearchParams } from "@/lib/page";
import { bankAccountOptions } from "@/lib/services/accounting-queries";
import { assetCategoryOptions, unregisteredInvoiceLines } from "@/lib/services/fixed-assets-queries";
import { supplierOptions } from "@/lib/services/purchasing-queries";

export const metadata = { title: "Register fixed asset" };

export default async function NewAssetPage({ searchParams }: { searchParams: SearchParams }) {
  await requireUser("accounting.manage");
  const params = await readParams(searchParams);
  const [categories, banks, suppliers, lines] = await Promise.all([assetCategoryOptions(), bankAccountOptions(), supplierOptions(), unregisteredInvoiceLines()]);
  const line = params.line ? lines.find((l) => l.lineId === params.line) : undefined;
  // Several categories can share a cost account, so a category is preselected only when the line's account settles it.
  const lineCategories = line ? categories.filter((c) => c.cost === line.accountCode) : [];

  const initial: Record<string, unknown> = line
    ? {
        funding: "supplier_invoice",
        supplierInvoiceLineId: line.lineId,
        name: line.description,
        acquisitionDate: line.invoiceDate,
        supplierId: line.supplierId,
        categoryId: lineCategories.length === 1 ? lineCategories[0].id : "",
      }
    : { funding: "bank", acquisitionDate: localDate(), bankAccountId: banks.length === 1 ? banks[0].value : "" };

  return (
    <div className="space-y-6">
      <Link href="/accounting/assets" className="text-[12.5px] text-mist hover:text-ink">
        ← Fixed assets
      </Link>
      <Notice title="How the asset was paid for decides what is posted">
        <ul className="list-disc space-y-1 pl-5">
          <li>
            <b>Paid from a bank account:</b> posts Dr the category&apos;s cost account, Cr the bank, on the acquisition date.
          </li>
          <li>
            <b>On a supplier invoice:</b> the invoice already posted the cost, so nothing new is posted. The asset takes the line&apos;s ringgit amount, including its share of purchase tax.
          </li>
          <li>
            <b>Already in the ledger:</b> for an asset whose cost was posted before the register existed (for example by a manual journal or an expense). Nothing is posted; enter the depreciation already charged, if any, so the register matches the ledger.
          </li>
          <li>
            <b>Opening balance:</b> brings in an asset from books kept before this ERP. Posts Dr cost, Cr accumulated depreciation (the amount already charged), Cr opening balance equity (3900) for the rest.
          </li>
        </ul>
      </Notice>
      {line && (
        <Notice tone="info" title={`Registering ${line.internalNo}: ${line.description}`}>
          {line.supplier}, invoice {line.supplierInvoiceNo} of {formatDate(line.invoiceDate)}, posted {formatMYR(fromSen(line.amountSen))} to account {line.accountCode}.
        </Notice>
      )}
      <Card>
        <CardHeader title="Register a fixed asset" description="Straight-line depreciation by month, from the depreciation start month to the end of the useful life, down to the residual value." />
        <CardBody>
          <EntityForm
            url="/api/accounting/assets"
            redirectTemplate="/accounting/assets/{id}"
            submitLabel="Register asset"
            initial={initial}
            fields={[
              { name: "name", label: "Asset name", required: true, placeholder: "e.g. MacBook Pro 14\", design" },
              {
                name: "categoryId",
                label: "Category",
                type: "select",
                required: true,
                options: categories.map((c) => ({ value: c.id, label: `${c.name} (${c.life} months, ${c.cost})` })),
                hint: line && lineCategories.length === 0 ? `No active category holds account ${line.accountCode}; add one on the Fixed assets page` : undefined,
              },
              {
                name: "funding",
                label: "Paid for by",
                type: "select",
                required: true,
                options: [
                  { value: "bank", label: "Bank account" },
                  { value: "supplier_invoice", label: "Supplier invoice (already posted)" },
                  { value: "existing", label: "Already in the ledger" },
                  { value: "opening", label: "Opening balance" },
                ],
              },
              { name: "bankAccountId", label: "Bank account", type: "select", options: banks, hint: "For assets paid from a bank account" },
              {
                name: "supplierInvoiceLineId",
                label: "Supplier invoice line",
                type: "select",
                options: lines.map((l) => ({ value: l.lineId, label: `${l.internalNo} · ${l.description} · ${formatMYR(fromSen(l.amountSen))}` })),
                hint: lines.length ? "For assets bought on a supplier invoice" : "No posted invoice lines on a fixed-asset account are waiting to be registered",
              },
              { name: "acquisitionDate", label: "Acquisition date", type: "date", hint: "Blank for a supplier-invoice asset uses the invoice date" },
              { name: "cost", label: "Cost (RM)", type: "money", hint: "Not used for a supplier-invoice asset: the line's amount is the cost" },
              { name: "residualValue", label: "Residual value (RM)", type: "money", hint: "What it should be worth at the end of its life; usually nil" },
              { name: "usefulLifeMonths", label: "Useful life (months)", type: "number", min: 1, max: 600, hint: "Blank uses the category's default" },
              { name: "depreciationStart", label: "Depreciation starts", type: "date", hint: "Any day in the first month to charge; blank uses the acquisition month" },
              { name: "openingAccumulated", label: "Depreciation already charged (RM)", type: "money", hint: "Already in the ledger or opening balance only" },
              { name: "openingThrough", label: "…covering up to", type: "date", hint: "Any day in the last month it covers; runs continue from the month after" },
              { name: "openingDate", label: "Opening balance date", type: "date", hint: "Opening balance only: the date the entry is posted; blank uses today" },
              { name: "supplierId", label: "Supplier", type: "select", options: suppliers.map((s) => ({ value: s.value, label: s.label })), hint: "Optional, for reference" },
              { name: "serialNo", label: "Serial no.", placeholder: "Optional" },
              { name: "location", label: "Location", placeholder: "e.g. Studio, Shah Alam" },
              { name: "description", label: "Notes", type: "textarea", span: 2 },
            ]}
          />
        </CardBody>
      </Card>
    </div>
  );
}
