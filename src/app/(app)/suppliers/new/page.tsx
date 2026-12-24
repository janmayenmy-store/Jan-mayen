import { SectionedForm } from "@/components/forms/sectioned-form";
import { Card, CardBody, PageHeader } from "@/components/ui";
import { requireUser } from "@/lib/auth/session";
import { listWithholdingCodes } from "@/lib/services/withholding-tax";
import { SUPPLIER_DEFAULTS, supplierSections } from "../supplier-fields";

export const metadata = { title: "New supplier" };

export default async function NewSupplierPage() {
  await requireUser("suppliers.manage");
  const codes = (await listWithholdingCodes({ activeOnly: true })).map(({ c }) => c);
  return (
    <>
      <PageHeader title="New supplier" />
      <Card>
        <CardBody>
          <SectionedForm url="/api/suppliers" sections={supplierSections(codes, "new")} initial={SUPPLIER_DEFAULTS} submitLabel="Add supplier" redirectTemplate="/suppliers/{id}" />
        </CardBody>
      </Card>
    </>
  );
}
