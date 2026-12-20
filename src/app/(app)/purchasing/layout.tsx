import { NavTabs } from "@/components/nav-tabs";
import { PageHeader } from "@/components/ui";
import { requireUser } from "@/lib/auth/session";
import { can, type Permission } from "@/lib/auth/rbac";

const TABS: { href: string; label: string; permission: Permission; exact?: boolean }[] = [
  { href: "/purchasing", label: "Overview", permission: "purchasing.view", exact: true },
  { href: "/purchasing/requisitions", label: "Requisitions", permission: "purchasing.view" },
  { href: "/purchasing/orders", label: "Purchase orders", permission: "purchasing.view" },
  { href: "/purchasing/receipts", label: "Goods received", permission: "purchasing.view" },
  { href: "/purchasing/returns", label: "Returns", permission: "purchasing.view" },
  { href: "/purchasing/invoices", label: "Supplier invoices", permission: "purchasing.view" },
  { href: "/purchasing/credit-notes", label: "Credit notes", permission: "purchasing.view" },
  { href: "/purchasing/payments", label: "Payments", permission: "accounting.view" },
  { href: "/purchasing/report", label: "Purchase report", permission: "purchasing.view" },
];

export default async function PurchasingLayout({ children }: { children: React.ReactNode }) {
  const user = await requireUser("purchasing.view");
  return (
    <>
      <PageHeader title="Purchasing" description="Requisition → purchase order → goods received (with landed cost) → supplier invoice → payment, with returns and supplier credit notes." />
      <NavTabs tabs={TABS.filter((t) => can(user.role, t.permission))} />
      {children}
    </>
  );
}
