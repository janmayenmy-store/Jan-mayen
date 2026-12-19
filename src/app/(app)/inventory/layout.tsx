import { NavTabs } from "@/components/nav-tabs";
import { PageHeader } from "@/components/ui";
import { requireUser } from "@/lib/auth/session";

const TABS = [
  { href: "/inventory", label: "Stock", exact: true },
  { href: "/inventory/movements", label: "Movements" },
  { href: "/inventory/adjustments", label: "Adjustments" },
  { href: "/inventory/transfers", label: "Transfers" },
  { href: "/inventory/stocktakes", label: "Stocktakes" },
  { href: "/inventory/analysis", label: "Analysis" },
  { href: "/inventory/warehouses", label: "Warehouses" },
];

export default async function InventoryLayout({ children }: { children: React.ReactNode }) {
  await requireUser("inventory.view");
  return (
    <>
      <PageHeader title="Inventory" description="Stock by variant, size and colour across warehouses and Shopify locations, with every movement recorded." />
      <NavTabs tabs={TABS} />
      {children}
    </>
  );
}
