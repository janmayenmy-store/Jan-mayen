import type { Role } from "@/lib/db/schema";

export const ROLES: { id: Role; label: string; description: string }[] = [
  { id: "super_admin", label: "Super Administrator", description: "Full access including users, integrations and security settings." },
  { id: "director", label: "Director / Business Owner", description: "Sees every module and report; approves purchases; cannot manage integrations." },
  { id: "finance", label: "Finance", description: "Accounting, expenses, supplier payments, financial reports." },
  { id: "inventory_manager", label: "Inventory Manager", description: "Products, stock, warehouses, purchasing and suppliers." },
  { id: "marketing_manager", label: "Marketing Manager", description: "Campaigns, social analytics, customer segments." },
  { id: "operations", label: "Operations Staff", description: "Orders, fulfilment and day-to-day stock movements." },
];

export const PERMISSIONS = [
  "dashboard.view",
  "dashboard.financials", // profit, margins, expenses on the overview
  "sales.view",
  "orders.view",
  "orders.manage", // shipping cost entry, notes, manual resync
  "products.view",
  "products.manage",
  "inventory.view",
  "inventory.manage", // adjustments, transfers, stocktakes
  "inventory.valuation", // cost and valuation figures
  "purchasing.view",
  "purchasing.manage",
  "purchasing.approve",
  "suppliers.view",
  "suppliers.manage",
  "customers.view",
  "customers.pii", // email / phone visible
  "customers.export",
  "marketing.view",
  "marketing.manage",
  "social.view",
  "social.manage", // CSV imports, follower snapshots, post-product links
  "accounting.view",
  "accounting.manage",
  "accounting.lock", // lock periods
  "reports.view",
  "reports.financial",
  "reports.generate",
  "ai.use",
  "sync.view",
  "sync.run",
  "settings.view",
  "settings.manage",
  "integrations.manage",
  "users.manage",
  "audit.view",
] as const;

export type Permission = (typeof PERMISSIONS)[number];

const all = [...PERMISSIONS] as Permission[];

const MATRIX: Record<Role, Permission[]> = {
  super_admin: all,
  director: all.filter((p) => !["integrations.manage", "users.manage", "settings.manage"].includes(p)),
  finance: [
    "dashboard.view", "dashboard.financials", "sales.view", "orders.view", "orders.manage", "products.view",
    "inventory.view", "inventory.valuation", "purchasing.view", "suppliers.view", "suppliers.manage",
    "customers.view", "marketing.view", "social.view", "accounting.view", "accounting.manage", "accounting.lock",
    "reports.view", "reports.financial", "reports.generate", "ai.use", "sync.view", "settings.view",
  ],
  inventory_manager: [
    "dashboard.view", "sales.view", "orders.view", "products.view", "products.manage", "inventory.view",
    "inventory.manage", "inventory.valuation", "purchasing.view", "purchasing.manage", "suppliers.view",
    "suppliers.manage", "reports.view", "reports.generate", "ai.use", "sync.view", "sync.run",
  ],
  marketing_manager: [
    "dashboard.view", "sales.view", "orders.view", "products.view", "inventory.view", "customers.view",
    "customers.pii", "customers.export", "marketing.view", "marketing.manage", "social.view", "social.manage",
    "reports.view", "reports.generate", "ai.use", "sync.view",
  ],
  operations: [
    "dashboard.view", "orders.view", "orders.manage", "products.view", "inventory.view", "inventory.manage",
    "purchasing.view", "suppliers.view", "customers.view", "customers.pii", "sync.view",
  ],
};

export function permissionsFor(role: Role): Set<Permission> {
  return new Set(MATRIX[role] ?? []);
}

export function can(role: Role, permission: Permission): boolean {
  return permissionsFor(role).has(permission);
}

export function roleLabel(role: Role): string {
  return ROLES.find((r) => r.id === role)?.label ?? role;
}

export const isRole = (v: unknown): v is Role => typeof v === "string" && ROLES.some((r) => r.id === v);
