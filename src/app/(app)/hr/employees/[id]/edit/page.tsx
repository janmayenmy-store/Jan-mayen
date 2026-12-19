import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { eq } from "drizzle-orm";
import { ArrowLeft } from "lucide-react";
import { SectionedForm } from "@/components/forms/sectioned-form";
import { Card, CardBody, CardHeader } from "@/components/ui";
import { requireUser } from "@/lib/auth/session";
import { can } from "@/lib/auth/rbac";
import { db, schema } from "@/lib/db";
import { readEmployeePii } from "@/lib/services/hr";
import { userOptions } from "@/lib/services/hr-queries";
import { employeeSections } from "../../../employee-fields";

export const metadata = { title: "Edit employee" };

export default async function EditEmployeePage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireUser("hr.manage");
  if (!can(user.role, "payroll.manage")) redirect("/forbidden?need=payroll.manage");
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const [e] = await db().select().from(schema.employees).where(eq(schema.employees.id, id)).limit(1);
  if (!e) notFound();
  const includePii = can(user.role, "hr.pii");
  // Opening the form shows the decrypted identifiers, so it is logged like any other view.
  const pii = includePii ? await readEmployeePii(user.id, id) : null;
  const { pii: _enc, ...cols } = e;
  const initial: Record<string, unknown> = {
    ...cols,
    pcbCategory: String(e.pcbCategory),
    basicSalary: Number(e.basicSalary),
    epfEmployeeRate: e.epfEmployeeRate == null ? "" : Number(e.epfEmployeeRate),
    epfEmployerRate: e.epfEmployerRate == null ? "" : Number(e.epfEmployerRate),
    zakatMonthly: Number(e.zakatMonthly) || "",
    tp3Gross: Number(e.tp3Gross) || "",
    tp3Epf: Number(e.tp3Epf) || "",
    tp3Pcb: Number(e.tp3Pcb) || "",
    tp3Zakat: Number(e.tp3Zakat) || "",
    ...(pii ? Object.fromEntries(Object.entries(pii).map(([k, v]) => [`pii.${k}`, v])) : {}),
  };
  const sections = employeeSections({ users: await userOptions(id), includePii, includePay: true });
  return (
    <>
      <Link href={`/hr/employees/${id}`} className="mb-3 inline-flex items-center gap-1 text-[12.5px] font-medium text-mist hover:text-ink">
        <ArrowLeft size={14} aria-hidden /> {e.fullName}
      </Link>
      <Card>
        <CardHeader title={`Edit ${e.fullName}`} description={`${e.employeeNo}. Changes apply to payroll runs that are still in draft once they are regenerated or recalculated.`} />
        <CardBody>
          <SectionedForm url={`/api/hr/employees/${id}`} method="PATCH" sections={sections} initial={initial} submitLabel="Save changes" redirectTemplate={`/hr/employees/${id}`} />
        </CardBody>
      </Card>
    </>
  );
}
