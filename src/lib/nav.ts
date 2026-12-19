import type { Permission } from "@/lib/auth/rbac";

export type NavItem = { href: string; label: string; icon: string; permission: Permission | Permission[] };

/** The top-level modules (the 14 requested, plus HR & Payroll and self-service). A user sees an item if they hold any listed permission. */
export const NAV: NavItem[] = [
  { href: "/", label: "Overview", icon: "LayoutDashboard", permission: "dashboard.view" },
  { href: "/sales", label: "Sales", icon: "TrendingUp", permission: "sales.view" },
  { href: "/orders", label: "Orders", icon: "ShoppingBag", permission: "orders.view" },
  { href: "/products", label: "Products", icon: "Shirt", permission: "products.view" },
  { href: "/inventory", label: "Inventory", icon: "Boxes", permission: "inventory.view" },
  { href: "/purchasing", label: "Purchasing", icon: "ClipboardList", permission: "purchasing.view" },
  { href: "/suppliers", label: "Suppliers", icon: "Factory", permission: "suppliers.view" },
  { href: "/customers", label: "Customers", icon: "Users", permission: "customers.view" },
  { href: "/marketing", label: "Marketing", icon: "Megaphone", permission: "marketing.view" },
  { href: "/social", label: "Social Media Analytics", icon: "AtSign", permission: "social.view" },
  { href: "/accounting", label: "Accounting", icon: "Landmark", permission: "accounting.view" },
  { href: "/hr", label: "HR & Payroll", icon: "IdCard", permission: ["hr.view", "payroll.view"] },
  { href: "/reports", label: "Reports", icon: "FileBarChart", permission: "reports.view" },
  { href: "/assistant", label: "AI Business Assistant", icon: "Sparkles", permission: "ai.use" },
  { href: "/me", label: "My HR", icon: "UserRound", permission: "self.service" },
  { href: "/settings", label: "Settings", icon: "Settings", permission: ["settings.view", "sync.view", "users.manage"] },
];
