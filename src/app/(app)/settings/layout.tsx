import { NavTabs } from "@/components/nav-tabs";
import { PageHeader } from "@/components/ui";
import { requireUser } from "@/lib/auth/session";
import { can, type Permission } from "@/lib/auth/rbac";

const TABS: { href: string; label: string; permission: Permission; exact?: boolean }[] = [
  { href: "/settings", label: "Company", permission: "settings.view", exact: true },
  { href: "/settings/integrations", label: "Integrations", permission: "integrations.manage" },
  { href: "/settings/sync", label: "Sync", permission: "sync.view" },
  { href: "/settings/rules", label: "Business rules", permission: "settings.view" },
  { href: "/settings/users", label: "Users & roles", permission: "users.manage" },
  { href: "/settings/audit", label: "Audit log", permission: "audit.view" },
  { href: "/settings/system", label: "System", permission: "settings.view" },
];

export default async function SettingsLayout({ children }: { children: React.ReactNode }) {
  const user = await requireUser();
  const tabs = TABS.filter((t) => can(user.role, t.permission));
  return (
    <>
      <PageHeader title="Settings" description="Company details, integrations, sync, business rules, users and system health." />
      <NavTabs tabs={tabs} />
      {children}
    </>
  );
}
