import { AppShell } from "@/components/layout/app-shell";
import { can, roleLabel } from "@/lib/auth/rbac";
import { requireUser } from "@/lib/auth/session";
import { NAV } from "@/lib/nav";

export const dynamic = "force-dynamic";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const user = await requireUser();
  const nav = NAV.filter((n) => (Array.isArray(n.permission) ? n.permission : [n.permission]).some((p) => can(user.role, p)));
  return (
    <AppShell user={{ name: user.name, email: user.email, roleLabel: roleLabel(user.role) }} nav={nav}>
      {children}
    </AppShell>
  );
}
