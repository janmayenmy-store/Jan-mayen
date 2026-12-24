import { NavTabs } from "@/components/nav-tabs";
import { PageHeader } from "@/components/ui";
import { requireUser } from "@/lib/auth/session";

const TABS = [
  { href: "/accounting", label: "Overview", exact: true },
  { href: "/accounting/statements", label: "Statements" },
  { href: "/accounting/equity", label: "Equity" },
  { href: "/accounting/journal", label: "Journal" },
  { href: "/accounting/ledger", label: "General ledger" },
  { href: "/accounting/expenses", label: "Expenses" },
  { href: "/accounting/approvals", label: "Approvals" },
  { href: "/accounting/bank", label: "Bank" },
  { href: "/accounting/assets", label: "Fixed assets" },
  { href: "/accounting/exchange-rates", label: "Exchange rates" },
  { href: "/accounting/receivables", label: "Receivables" },
  { href: "/accounting/payables", label: "Payables" },
  { href: "/accounting/payments-due", label: "Payments due" },
  { href: "/accounting/reconciliation", label: "Reconciliation" },
  { href: "/accounting/year-end", label: "Year-end" },
  { href: "/accounting/tax", label: "SST" },
  { href: "/accounting/einvoices", label: "e-Invoices" },
  { href: "/accounting/withholding", label: "Withholding tax" },
  { href: "/accounting/accounts", label: "Chart of accounts" },
  { href: "/accounting/expense-categories", label: "Expense categories" },
];

export default async function AccountingLayout({ children }: { children: React.ReactNode }) {
  await requireUser("accounting.view");
  return (
    <>
      <PageHeader
        title="Accounting"
        description="Management ledger in MYR, posted automatically from Shopify, purchasing, inventory, payroll and expenses. Your accountant's books remain the official record."
      />
      <NavTabs tabs={TABS} />
      {children}
    </>
  );
}
