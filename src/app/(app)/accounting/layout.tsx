import { GroupedNavTabs, type TabGroup } from "@/components/nav-tabs";
import { PageHeader } from "@/components/ui";
import { requireUser } from "@/lib/auth/session";

/** Grouped so every page is in view without scrolling: the groups on one row, the open group's pages below. */
const GROUPS: TabGroup[] = [
  { label: "Overview", tabs: [{ href: "/accounting", label: "Overview", exact: true }] },
  {
    label: "Books",
    tabs: [
      { href: "/accounting/journal", label: "Journal" },
      { href: "/accounting/ledger", label: "General ledger" },
      { href: "/accounting/expenses", label: "Expenses" },
      { href: "/accounting/approvals", label: "Approvals" },
      { href: "/accounting/bank", label: "Bank" },
      { href: "/accounting/reconciliation", label: "Reconciliation" },
      { href: "/accounting/assets", label: "Fixed assets" },
    ],
  },
  {
    label: "Payables & receivables",
    tabs: [
      { href: "/accounting/payments-due", label: "Payments due" },
      { href: "/accounting/vouchers", label: "Payment vouchers" },
      { href: "/accounting/payables", label: "Payables" },
      { href: "/accounting/receivables", label: "Receivables" },
    ],
  },
  {
    label: "Reports",
    tabs: [
      { href: "/accounting/statements", label: "Statements" },
      { href: "/accounting/equity", label: "Equity" },
      { href: "/accounting/year-end", label: "Year-end" },
    ],
  },
  {
    label: "Tax",
    tabs: [
      { href: "/accounting/tax", label: "SST" },
      { href: "/accounting/einvoices", label: "e-Invoices" },
      { href: "/accounting/withholding", label: "Withholding tax" },
    ],
  },
  {
    label: "Setup",
    tabs: [
      { href: "/accounting/accounts", label: "Chart of accounts" },
      { href: "/accounting/expense-categories", label: "Expense categories" },
      { href: "/accounting/exchange-rates", label: "Exchange rates" },
    ],
  },
];

export default async function AccountingLayout({ children }: { children: React.ReactNode }) {
  await requireUser("accounting.view");
  return (
    <>
      <PageHeader
        title="Accounting"
        description="Management ledger in MYR, posted automatically from Shopify, purchasing, inventory, payroll and expenses. Your accountant's books remain the official record."
      />
      <GroupedNavTabs groups={GROUPS} />
      {children}
    </>
  );
}
