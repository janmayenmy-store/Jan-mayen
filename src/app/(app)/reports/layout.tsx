import { NavTabs } from "@/components/nav-tabs";
import { PageHeader } from "@/components/ui";
import { requireUser } from "@/lib/auth/session";

const TABS = [
  { href: "/reports", label: "Business reports", exact: true },
  { href: "/reports/library", label: "Exports by module" },
  { href: "/reports/schedule", label: "Schedule & email" },
];

export default async function ReportsLayout({ children }: { children: React.ReactNode }) {
  await requireUser("reports.view");
  return (
    <>
      <PageHeader title="Reports" description="Daily, weekly, monthly and custom business reports as PDF, Excel or CSV. Every report states its period, comparison period and data sources." />
      <NavTabs tabs={TABS} />
      {children}
    </>
  );
}
