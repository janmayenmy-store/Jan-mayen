import { SectionedForm } from "@/components/forms/sectioned-form";
import { Card, CardBody, PageHeader } from "@/components/ui";
import { requireUser } from "@/lib/auth/session";
import { SUPPLIER_DEFAULTS, SUPPLIER_SECTIONS } from "../supplier-fields";

export const metadata = { title: "New supplier" };

export default async function NewSupplierPage() {
  await requireUser("suppliers.manage");
  return (
    <>
      <PageHeader title="New supplier" />
      <Card>
        <CardBody>
          <SectionedForm url="/api/suppliers" sections={SUPPLIER_SECTIONS} initial={SUPPLIER_DEFAULTS} submitLabel="Add supplier" redirectTemplate="/suppliers/{id}" />
        </CardBody>
      </Card>
    </>
  );
}
