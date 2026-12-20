import { DocumentForm } from "@/components/forms/document-form";
import { Card, CardBody, CardHeader, Notice } from "@/components/ui";
import { requireUser } from "@/lib/auth/session";
import { localDate } from "@/lib/dates";
import { readParams, type SearchParams } from "@/lib/page";
import { latestRates } from "@/lib/services/fx";
import { supplierOptions } from "@/lib/services/purchasing-queries";
import { PO_COLUMNS, currencyLinks, defaultRate, poFields } from "../po-fields";

export const metadata = { title: "New purchase order" };

export default async function NewOrderPage({ searchParams }: { searchParams: SearchParams }) {
  await requireUser("purchasing.manage");
  const params = await readParams(searchParams);
  const [suppliers, rates] = await Promise.all([supplierOptions(), latestRates()]);
  const pre = suppliers.find((s) => s.value === params.supplier);
  return (
    <Card>
      <CardHeader title="New purchase order" description="Saved as a draft. A Director or Super Administrator approves it before stock can be received against it." />
      <CardBody>
        {suppliers.length === 0 ? (
          <Notice tone="caution" title="No active suppliers">
            Add a supplier first under Suppliers.
          </Notice>
        ) : (
          <DocumentForm
            url="/api/purchasing/orders"
            submitLabel="Save draft"
            redirectTemplate="/purchasing/orders/{id}"
            fields={poFields(suppliers, rates)}
            columns={PO_COLUMNS}
            initial={{ supplierId: pre?.value ?? "", orderDate: localDate(), currency: pre?.currency ?? "MYR", exchangeRate: defaultRate(pre?.currency, rates) }}
            linked={currencyLinks(suppliers, rates)}
            totals={{ qty: "quantity", amount: "unitCost", currencyField: "currency" }}
          />
        )}
        <p className="mt-4 text-[11.5px] text-mist">
          Picking a product fills the unit cost from its current average cost in MYR, when one is known. Change it to the supplier&apos;s quoted price, in the order currency. Approval needs a cost on every line.
        </p>
      </CardBody>
    </Card>
  );
}
