import { DocumentForm } from "@/components/forms/document-form";
import { Card, CardBody, CardHeader } from "@/components/ui";
import { requireUser } from "@/lib/auth/session";
import { supplierOptions } from "@/lib/services/purchasing-queries";

export const metadata = { title: "New requisition" };

export default async function NewRequisitionPage() {
  await requireUser("purchasing.manage");
  const suppliers = await supplierOptions();
  return (
    <Card>
      <CardHeader title="New requisition" description="List what needs buying. Leave the supplier blank to use the variant's preferred supplier, or the product's default." />
      <CardBody>
        <DocumentForm
          url="/api/purchasing/requisitions"
          submitLabel="Save draft"
          redirectTemplate="/purchasing/requisitions/{id}"
          fields={[
            { name: "neededBy", label: "Needed by", type: "date" },
            { name: "note", label: "Reason / note", type: "textarea", span: 2, placeholder: "e.g. Raya restock — size M and L sold out" },
          ]}
          columns={[
            { name: "variantId", label: "Product", type: "variant", width: "38%", fill: { estimatedUnitCost: "cost" } },
            { name: "quantity", label: "Qty", type: "number", width: "90px" },
            { name: "supplierId", label: "Supplier", type: "select", options: [{ value: "", label: "Default supplier" }, ...suppliers.map((s) => ({ value: s.value, label: s.label }))] },
            { name: "estimatedUnitCost", label: "Est. unit cost (RM)", type: "money", width: "130px" },
            { name: "note", label: "Note", type: "text" },
          ]}
          totals={{ qty: "quantity", amount: "estimatedUnitCost" }}
        />
      </CardBody>
    </Card>
  );
}
