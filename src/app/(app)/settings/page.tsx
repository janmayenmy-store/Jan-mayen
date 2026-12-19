import { redirect } from "next/navigation";
import { EntityForm, type FieldDef } from "@/components/forms/entity-form";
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
  const company = await getSettings("company");
  const editable = can(user.role, "settings.manage");
  return (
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
  );
}
