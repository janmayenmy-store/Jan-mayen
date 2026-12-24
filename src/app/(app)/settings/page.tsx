import { redirect } from "next/navigation";
import { EntityForm, type FieldDef } from "@/components/forms/entity-form";
import { SectionedForm } from "@/components/forms/sectioned-form";
import { codeOptions } from "@/lib/einvoice/codes";
import { Card, CardBody, CardHeader, Notice } from "@/components/ui";
import { requireUser } from "@/lib/auth/session";
import { can } from "@/lib/auth/rbac";
import { getSettings } from "@/lib/settings";

export const metadata = { title: "Settings" };

const FIELDS: FieldDef[] = [
  { name: "legalName", label: "Legal name", required: true },
  { name: "brandName", label: "Brand name", required: true },
  { name: "registrationNo", label: "SSM registration no.", hint: "LLP number, used on e-Invoices" },
  { name: "tin", label: "LHDN tax identification no. (TIN)" },
  { name: "sstNo", label: "SST registration no.", hint: "Leave blank if not SST-registered" },
  { name: "msicCode", label: "MSIC code", placeholder: "e.g. 47711" },
  { name: "businessActivity", label: "Business activity description", span: 2 },
  { name: "address", label: "Registered address", type: "textarea", span: 2 },
  { name: "email", label: "Company email", type: "email" },
  { name: "phone", label: "Company phone" },
];

export default async function CompanySettingsPage() {
  const user = await requireUser();
  if (!can(user.role, "settings.view")) redirect(can(user.role, "sync.view") ? "/settings/sync" : "/forbidden");
  const [company, einvoice] = await Promise.all([getSettings("company"), getSettings("einvoice")]);
  const editable = can(user.role, "settings.manage");
  const flatEinvoice = { ...einvoice, address: undefined, ...Object.fromEntries(Object.entries(einvoice.address).map(([k, v]) => [`address.${k}`, v])) };
  return (
    <div className="space-y-6">
    <Card>
      <CardHeader title="Company" description="Used on reports and LHDN e-Invoices. The base currency is MYR." />
      <CardBody>
        {!editable && (
          <div className="mb-4">
            <Notice tone="info">Only the Super Administrator can change company details.</Notice>
          </div>
        )}
        {editable ? (
          <EntityForm url="/api/settings/company" method="PUT" fields={FIELDS} initial={company} />
        ) : (
          <dl className="grid gap-3 text-[13px] sm:grid-cols-2">
            {FIELDS.map((f) => (
              <div key={f.name}>
                <dt className="text-[11.5px] text-mist">{f.label}</dt>
                <dd className="whitespace-pre-wrap">{String((company as Record<string, unknown>)[f.name] || "—")}</dd>
              </div>
            ))}
          </dl>
        )}
      </CardBody>
    </Card>

    <Card id="einvoice">
      <CardHeader
        title="LHDN e-Invoice"
        description="How e-Invoices are built and where they are submitted. The MyInvois client ID and secret are entered under Settings → Integrations and stored encrypted."
      />
      <CardBody>
        <SectionedForm
          url="/api/settings/einvoice"
          method="PUT"
          readOnly={!editable}
          submitLabel="Save e-Invoice settings"
          initial={flatEinvoice}
          sections={[
            {
              title: "Submission",
              description: "Keep the sandbox until test documents validate there. Production documents are legal e-Invoices.",
              fields: [
                { name: "environment", label: "MyInvois environment", type: "select", options: [{ value: "sandbox", label: "Sandbox (pre-production)" }, { value: "production", label: "Production" }] },
                { name: "documentVersion", label: "Document version", type: "select", options: [{ value: "1.0", label: "1.0 (no digital signature)" }, { value: "1.1", label: "1.1 (signed; needs a certificate)" }] },
                { name: "orderClassification", label: "Classification for individual order e-Invoices", type: "select", options: codeOptions("classifications"), hint: "022 Others or 008 e-Commerce; confirm with your tax agent" },
                { name: "supplierIdType", label: "Company ID type", type: "select", options: [{ value: "BRN", label: "Business registration no. (BRN)" }, { value: "NRIC", label: "NRIC" }, { value: "PASSPORT", label: "Passport" }, { value: "ARMY", label: "Army no." }] },
                { name: "ttxNo", label: "Tourism tax no.", hint: "NA if not registered" },
              ],
            },
            {
              title: "Company address",
              description: "The registered address in the parts MyInvois requires. State: the Malaysian state name, e.g. Selangor.",
              fields: [
                { name: "address.line0", label: "Address line 1", span: 2 },
                { name: "address.line1", label: "Address line 2" },
                { name: "address.line2", label: "Address line 3" },
                { name: "address.postcode", label: "Postcode" },
                { name: "address.city", label: "City" },
                { name: "address.state", label: "State" },
                { name: "address.country", label: "Country (3-letter)", placeholder: "MYS" },
              ],
            },
          ]}
        />
      </CardBody>
    </Card>
    </div>
  );
}
