import { NavTabs } from "@/components/nav-tabs";
import { PageHeader } from "@/components/ui";
import { requireUser } from "@/lib/auth/session";
import { can, type Permission } from "@/lib/auth/rbac";

const TABS: { href: string; label: string; permission: Permission[]; exact?: boolean }[] = [
  { href: "/hr", label: "Employees", permission: ["hr.view"], exact: true },
  { href: "/hr/leave", label: "Leave", permission: ["hr.view"] },
  { href: "/hr/claims", label: "Claims", permission: ["hr.view"] },
  { href: "/hr/payroll", label: "Payroll", permission: ["payroll.view"] },
  { href: "/hr/setup", label: "Setup", permission: ["hr.manage", "payroll.view"] },
];

export default async function HrLayout({ children }: { children: React.ReactNode }) {
  const user = await requireUser();
  const tabs = TABS.filter((t) => t.permission.some((p) => can(user.role, p)));
  return (
    <>
      <PageHeader title="HR & Payroll" description="Employees, leave, expense claims and monthly payroll with EPF, SOCSO, EIS, LINDUNG, HRD levy and PCB." />
      <NavTabs tabs={tabs} />
      {children}
    </>
  );
}
