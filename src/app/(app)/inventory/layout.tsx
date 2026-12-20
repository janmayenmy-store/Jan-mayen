import { NavTabs } from "@/components/nav-tabs";
import { PageHeader } from "@/components/ui";
import { requireUser } from "@/lib/auth/session";
import { can, type Permission } from "@/lib/auth/rbac";

const TABS: { href: string; label: string; permission: Permission; exact?: boolean }[] = [
  { href: "/inventory", label: "Stock", permission: "inventory.view", exact: true },
  { href: "/inventory/movements", label: "Movements", permission: "inventory.view" },
  { href: "/inventory/adjustments", label: "Adjustments", permission: "inventory.view" },
  { href: "/inventory/transfers", label: "Transfers", permission: "inventory.view" },
  { href: "/inventory/stocktakes", label: "Stocktakes", permission: "inventory.view" },
  { href: "/inventory/analysis", label: "Analysis", permission: "inventory.view" },
  { href: "/inventory/valuation", label: "Valuation", permission: "inventory.valuation" },
  { href: "/inventory/warehouses", label: "Warehouses", permission: "inventory.view" },
];

export default async function InventoryLayout({ children }: { children: React.ReactNode }) {
  const user = await requireUser("inventory.view");
  return (
    <>
      <PageHeader title="Inventory" description="Stock by variant, size and colour across warehouses and Shopify locations, with every movement recorded." />
      <NavTabs tabs={TABS.filter((t) => can(user.role, t.permission))} />
      {children}
    </>
  );
}
