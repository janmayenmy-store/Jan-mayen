import { notFound } from "next/navigation";
import { eq } from "drizzle-orm";
import { SectionedForm } from "@/components/forms/sectioned-form";
import { Card, CardBody, PageHeader } from "@/components/ui";
import { requireUser } from "@/lib/auth/session";
import { listWithholdingCodes } from "@/lib/services/withholding-tax";
import { db, schema } from "@/lib/db";
import { flattenProfile, openProfile } from "@/lib/einvoice/profile-store";
import { supplierSections } from "../../supplier-fields";

export const metadata = { title: "Edit supplier" };

export default async function EditSupplierPage({ params }: { params: Promise<{ id: string }> }) {
  await requireUser("suppliers.manage");
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const [s] = await db().select().from(schema.suppliers).where(eq(schema.suppliers.id, id)).limit(1);
  if (!s) notFound();
  const codes = (await listWithholdingCodes({ activeOnly: true })).map(({ c }) => c);
  return (
    <>
      <PageHeader title={`Edit ${s.name}`} />
      <Card>
        <CardBody>
          <SectionedForm url={`/api/suppliers/${id}`} method="PATCH" sections={supplierSections(codes)} initial={{ ...s, einvoiceProfile: undefined, ...flattenProfile(openProfile(s.einvoiceProfile)) }} submitLabel="Save changes" redirectTemplate={`/suppliers/${id}`} />
        </CardBody>
      </Card>
    </>
  );
}
