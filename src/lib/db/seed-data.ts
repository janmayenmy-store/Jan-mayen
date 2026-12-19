import type { AccountType } from "./schema";

type AccountSeed = {
  code: string;
  name: string;
  type: AccountType;
  subtype: string;
  cashFlowCategory?: "cash" | "operating" | "investing" | "financing";
  description?: string;
};

/**
 * Management chart of accounts for a Malaysian online fashion retailer (PLT).
 * System accounts are referenced by code in automatic postings — rename freely, but keep the codes.
 */
export const CHART_OF_ACCOUNTS: AccountSeed[] = [
  // Assets
  { code: "1000", name: "Cash on Hand", type: "asset", subtype: "bank", cashFlowCategory: "cash" },
  { code: "1010", name: "Bank — Operating Account", type: "asset", subtype: "bank", cashFlowCategory: "cash" },
  { code: "1020", name: "Payment Gateway Clearing", type: "asset", subtype: "clearing", description: "Customer payments collected by gateways and not yet deposited to the bank." },
  { code: "1100", name: "Accounts Receivable — Customers", type: "asset", subtype: "receivable" },
  { code: "1200", name: "Inventory — Finished Goods", type: "asset", subtype: "inventory" },
  { code: "1300", name: "Prepayments & Deposits", type: "asset", subtype: "other_current" },
  { code: "1310", name: "Other Receivables", type: "asset", subtype: "other_current" },
  { code: "1500", name: "Equipment & Fixtures", type: "asset", subtype: "fixed_asset", cashFlowCategory: "investing" },
  { code: "1510", name: "Accumulated Depreciation", type: "asset", subtype: "fixed_asset", cashFlowCategory: "investing" },
  // Liabilities
  { code: "2000", name: "Accounts Payable — Suppliers", type: "liability", subtype: "payable" },
  { code: "2100", name: "Goods Received Not Invoiced", type: "liability", subtype: "accrual", description: "Stock received on a GRN that the supplier has not yet invoiced." },
  { code: "2200", name: "SST Payable", type: "liability", subtype: "tax_payable" },
  { code: "2300", name: "Accrued Expenses", type: "liability", subtype: "accrual" },
  { code: "2400", name: "Customer Credits & Gift Cards", type: "liability", subtype: "other_current" },
  { code: "2500", name: "Partner / Director Loans", type: "liability", subtype: "loan", cashFlowCategory: "financing" },
  // Equity
  { code: "3000", name: "Partners' Capital", type: "equity", subtype: "capital", cashFlowCategory: "financing" },
  { code: "3100", name: "Partners' Drawings", type: "equity", subtype: "drawings", cashFlowCategory: "financing" },
  { code: "3200", name: "Retained Earnings", type: "equity", subtype: "retained_earnings" },
  { code: "3900", name: "Opening Balance Equity", type: "equity", subtype: "opening_balance", description: "Offset for opening stock and balances brought into the ERP." },
  // Income
  { code: "4000", name: "Sales — Online Store", type: "income", subtype: "revenue" },
  { code: "4010", name: "Sales Returns & Refunds", type: "income", subtype: "revenue_contra" },
  { code: "4020", name: "Sales Discounts", type: "income", subtype: "revenue_contra" },
  { code: "4100", name: "Shipping Income", type: "income", subtype: "shipping_income" },
  { code: "4900", name: "Other Income", type: "income", subtype: "other_income" },
  // Cost of sales
  { code: "5000", name: "Cost of Goods Sold", type: "expense", subtype: "cogs" },
  { code: "5010", name: "Inventory Shrinkage & Write-offs", type: "expense", subtype: "cogs" },
  // Operating expenses
  { code: "6000", name: "Advertising", type: "expense", subtype: "marketing" },
  { code: "6010", name: "Social Media Marketing", type: "expense", subtype: "marketing" },
  { code: "6020", name: "Influencers & Content Production", type: "expense", subtype: "marketing" },
  { code: "6100", name: "Shipping & Logistics", type: "expense", subtype: "opex" },
  { code: "6110", name: "Packaging Materials", type: "expense", subtype: "opex" },
  { code: "6200", name: "Payment Gateway Fees", type: "expense", subtype: "opex" },
  { code: "6300", name: "Website & Platform Subscriptions", type: "expense", subtype: "opex" },
  { code: "6310", name: "Software Subscriptions", type: "expense", subtype: "opex" },
  { code: "6400", name: "Professional Fees", type: "expense", subtype: "opex" },
  { code: "6500", name: "Salaries & Wages", type: "expense", subtype: "opex" },
  { code: "6510", name: "EPF / SOCSO / EIS Contributions", type: "expense", subtype: "opex" },
  { code: "6600", name: "Rental", type: "expense", subtype: "opex" },
  { code: "6700", name: "Office Expenses & Utilities", type: "expense", subtype: "opex" },
  { code: "6800", name: "Bank Charges", type: "expense", subtype: "opex" },
  { code: "6900", name: "Depreciation", type: "expense", subtype: "opex" },
  { code: "6990", name: "Miscellaneous Expenses", type: "expense", subtype: "opex" },
  { code: "7000", name: "Tax Expense", type: "expense", subtype: "tax" },
];

/** System account codes used by automatic postings. */
export const ACC = {
  cash: "1000",
  bank: "1010",
  gatewayClearing: "1020",
  receivable: "1100",
  inventory: "1200",
  payable: "2000",
  grni: "2100",
  sstPayable: "2200",
  customerCredits: "2400",
  openingEquity: "3900",
  retainedEarnings: "3200",
  sales: "4000",
  returns: "4010",
  discounts: "4020",
  shippingIncome: "4100",
  cogs: "5000",
  shrinkage: "5010",
  gatewayFees: "6200",
  shippingExpense: "6100",
  bankCharges: "6800",
} as const;

export const EXPENSE_CATEGORIES: { name: string; accountCode: string; isMarketing?: boolean }[] = [
  { name: "Inventory purchases (settles goods received)", accountCode: "2100" },
  { name: "Advertising", accountCode: "6000", isMarketing: true },
  { name: "Social media", accountCode: "6010", isMarketing: true },
  { name: "Influencers & content", accountCode: "6020", isMarketing: true },
  { name: "Website subscriptions", accountCode: "6300" },
  { name: "Software subscriptions", accountCode: "6310" },
  { name: "Logistics", accountCode: "6100" },
  { name: "Packaging", accountCode: "6110" },
  { name: "Payment gateway fees", accountCode: "6200" },
  { name: "Professional fees", accountCode: "6400" },
  { name: "Salaries", accountCode: "6500" },
  { name: "Statutory contributions (EPF/SOCSO/EIS)", accountCode: "6510" },
  { name: "Rental", accountCode: "6600" },
  { name: "Office expenses", accountCode: "6700" },
  { name: "Bank charges", accountCode: "6800" },
  { name: "Miscellaneous expenses", accountCode: "6990" },
];

/**
 * Tax codes. Rates reflect Malaysian SST as commonly applied; confirm with your tax adviser which,
 * if any, apply to JAN MAYEN WORKS PLT before relying on them.
 */
export const TAX_CODES = [
  { code: "OS", name: "Out of scope / not SST-registered", rate: "0", type: "out_of_scope" as const, note: "Default while the business is not SST-registered." },
  { code: "EX", name: "Exempt", rate: "0", type: "exempt" as const },
  { code: "ST10", name: "Sales tax 10%", rate: "0.10", type: "sales_tax" as const, note: "Verify applicability with your tax adviser." },
  { code: "ST5", name: "Sales tax 5%", rate: "0.05", type: "sales_tax" as const, note: "Verify applicability with your tax adviser." },
  { code: "SV8", name: "Service tax 8%", rate: "0.08", type: "service_tax" as const, note: "Verify applicability with your tax adviser." },
  { code: "SV6", name: "Service tax 6%", rate: "0.06", type: "service_tax" as const, note: "Verify applicability with your tax adviser." },
];

export const GATEWAY_FEE_RULES = [
  { gateway: "Bank Deposit", percent: "0", fixedFee: "0", clearingAccountCode: "1010", note: "Manual bank transfer — paid straight into the operating bank account, no gateway fee." },
  { gateway: "manual", percent: "0", fixedFee: "0", clearingAccountCode: "1010", note: "Manual payment recorded in Shopify." },
];
