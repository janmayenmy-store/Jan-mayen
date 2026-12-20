import type { Role } from "@/lib/db/schema";

export const ROLES: { id: Role; label: string; description: string }[] = [
  { id: "super_admin", label: "Super Administrator", description: "Full access including users, integrations and security settings." },
  { id: "director", label: "Director / Business Owner", description: "Sees every module and report; approves purchases, payments, journals, leave, claims and payroll with no limit; cannot manage integrations." },
  { id: "finance_manager", label: "Finance Manager", description: "Everything an Accountant does, plus approving journals, expenses, supplier invoices, payments, purchases and payroll up to an approval limit, and locking periods." },
  { id: "accountant", label: "Accountant", description: "Prepares journals, expenses, supplier invoices and payments, and prepares payroll. Cannot approve, lock periods or close the books." },
  { id: "auditor", label: "Auditor", description: "Reads every financial record, report and the audit log, and exports them. Cannot change anything." },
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
  "inventory.warehouses", // add and edit warehouses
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
  "accounting.approve", // approve journals, expenses, supplier invoices and payments, up to the role's limit
  "accounting.lock", // lock periods and close the books
  "accounting.reopen_year", // reopen a closed financial year (reverses the profit allocation)
  "reports.view",
  "reports.financial",
  "reports.generate",
  "ai.use",
  "hr.view", // employee directory
  "hr.manage", // employees, leave types, holidays, balances
  "hr.pii", // IC, bank, tax and EPF/SOCSO numbers
  "hr.approve", // approve leave and expense claims
  "payroll.view", // salaries, payroll runs, payslips of all employees
  "payroll.manage", // prepare payroll runs
  "payroll.approve", // approve/void runs, verify statutory rule sets, record payments
  "self.service", // own payslips, leave and claims (requires a linked employee record)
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

/** Prepares financial documents; approval, period locks and closing belong to other roles. */
const ACCOUNTANT: Permission[] = [
  "dashboard.view", "dashboard.financials", "sales.view", "orders.view", "orders.manage", "products.view",
  "inventory.view", "inventory.valuation", "purchasing.view", "suppliers.view", "suppliers.manage",
  "customers.view", "marketing.view", "social.view", "accounting.view", "accounting.manage",
  "reports.view", "reports.financial", "reports.generate", "ai.use", "sync.view", "settings.view",
  "hr.view", "hr.pii", "payroll.view", "payroll.manage", "self.service",
];

/** Read and export only. The API refuses every change from this role whatever its permissions say (src/lib/api.ts). */
const AUDITOR: Permission[] = [
  "dashboard.view", "dashboard.financials", "sales.view", "orders.view", "products.view", "inventory.view",
  "inventory.valuation", "purchasing.view", "suppliers.view", "customers.view", "marketing.view", "social.view",
  "accounting.view", "reports.view", "reports.financial", "reports.generate", "ai.use", "hr.view", "payroll.view",
  "sync.view", "settings.view", "audit.view",
];

const MATRIX: Record<Role, Permission[]> = {
  super_admin: all,
  director: all.filter((p) => !["integrations.manage", "users.manage", "settings.manage"].includes(p)),
  finance_manager: [...ACCOUNTANT, "accounting.approve", "accounting.lock", "purchasing.approve", "payroll.approve", "audit.view"],
  accountant: ACCOUNTANT,
  auditor: AUDITOR,
  inventory_manager: [
    "dashboard.view", "sales.view", "orders.view", "products.view", "products.manage", "inventory.view",
    "inventory.manage", "inventory.valuation", "inventory.warehouses", "purchasing.view", "purchasing.manage", "suppliers.view",
    "suppliers.manage", "reports.view", "reports.generate", "ai.use", "sync.view", "sync.run", "self.service",
  ],
  marketing_manager: [
    "dashboard.view", "sales.view", "orders.view", "products.view", "inventory.view", "customers.view",
    "customers.pii", "customers.export", "marketing.view", "marketing.manage", "social.view", "social.manage",
    "reports.view", "reports.generate", "ai.use", "sync.view", "self.service",
  ],
  operations: [
    "dashboard.view", "orders.view", "orders.manage", "products.view", "inventory.view", "inventory.manage",
    "purchasing.view", "suppliers.view", "customers.view", "customers.pii", "sync.view", "self.service",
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
