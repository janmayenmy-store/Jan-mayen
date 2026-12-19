import { SectionedForm } from "@/components/forms/sectioned-form";
import { Card, CardBody, CardHeader } from "@/components/ui";
import { requireUser } from "@/lib/auth/session";
import { can } from "@/lib/auth/rbac";
import { userOptions } from "@/lib/services/hr-queries";
import { EMPLOYEE_DEFAULTS, employeeSections } from "../../employee-fields";

export const metadata = { title: "New employee" };

export default async function NewEmployeePage() {
  const user = await requireUser("hr.manage");
  const users = await userOptions();
  const sections = employeeSections({ users, includePii: can(user.role, "hr.pii"), includePay: can(user.role, "payroll.manage") });
  return (
    <Card>
      <CardHeader title="New employee" description="Employee numbers are assigned automatically." />
      <CardBody>
        <SectionedForm url="/api/hr/employees" sections={sections} initial={EMPLOYEE_DEFAULTS} submitLabel="Create employee" redirectTemplate="/hr/employees/{id}" />
      </CardBody>
    </Card>
  );
}
