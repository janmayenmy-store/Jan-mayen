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
  { code: "2310", name: "Salaries Payable", type: "liability", subtype: "accrual", description: "Net pay from approved payroll runs not yet paid to employees." },
  { code: "2320", name: "EPF Payable", type: "liability", subtype: "statutory_payable" },
  { code: "2330", name: "SOCSO & LINDUNG Payable", type: "liability", subtype: "statutory_payable" },
  { code: "2340", name: "EIS Payable", type: "liability", subtype: "statutory_payable" },
  { code: "2350", name: "PCB / MTD Payable", type: "liability", subtype: "statutory_payable" },
  { code: "2360", name: "Zakat Payable", type: "liability", subtype: "statutory_payable" },
  { code: "2370", name: "HRD Corp Levy Payable", type: "liability", subtype: "statutory_payable" },
  { code: "2380", name: "Other Payroll Deductions Payable", type: "liability", subtype: "accrual" },
  {
    code: "2390",
    name: "Withholding Tax Payable",
    type: "liability",
    subtype: "statutory_payable",
    description: "Tax withheld from payments to suppliers (Income Tax Act 1967, sections 107A, 109, 109B and others), owed to LHDN within one month of paying or crediting.",
  },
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
  { code: "4910", name: "Realised Foreign Exchange Gain / (Loss)", type: "income", subtype: "other_income", description: "Difference between the ringgit booked on a foreign-currency supplier invoice and the ringgit paid to settle it." },
  { code: "4930", name: "Unrealised Foreign Exchange Gain / (Loss)", type: "income", subtype: "other_income", description: "Period-end revaluation of open foreign-currency payables at the closing rate; reversed on the first day of the next period." },
  { code: "4920", name: "Gain / (Loss) on Disposal of Fixed Assets", type: "income", subtype: "other_income", cashFlowCategory: "investing", description: "Proceeds from selling or scrapping a fixed asset less its net book value at disposal." },
  // 5000 – Cost of sales. 5000 itself receives the cost of goods sold, posted automatically when orders sell.
  { code: "5000", name: "Cost of sales", type: "expense", subtype: "cogs", description: "Cost of the stock sold, posted automatically at its average cost when an order is fulfilled." },
  {
    code: "5010",
    name: "Purchases / raw materials",
    type: "expense",
    subtype: "cogs",
    description: "Materials used up straight away and not kept as stock. Stock for sale is bought through Purchasing (purchase order and goods received), so it is not expensed here.",
  },
  { code: "5020", name: "Direct labour", type: "expense", subtype: "cogs" },
  { code: "5030", name: "Freight and import duty", type: "expense", subtype: "cogs", description: "Charges not added to stock cost as landed cost on a goods received note." },
  { code: "5040", name: "Subcontractors", type: "expense", subtype: "cogs" },
  { code: "5050", name: "Packaging", type: "expense", subtype: "cogs" },
  { code: "5060", name: "Inventory shrinkage and write-offs", type: "expense", subtype: "cogs" },
  {
    code: "5070",
    name: "Purchase return cost variance",
    type: "expense",
    subtype: "cogs",
    description: "Average cost of goods returned to suppliers less the supplier's price credited for them: landed charges on returned goods and average-cost blending.",
  },
  // 6000 – Staff costs
  { code: "6010", name: "Salaries and wages", type: "expense", subtype: "opex" },
  { code: "6020", name: "Overtime and allowances", type: "expense", subtype: "opex" },
  { code: "6030", name: "Bonus and commission", type: "expense", subtype: "opex" },
  { code: "6040", name: "EPF (employer)", type: "expense", subtype: "opex" },
  { code: "6050", name: "SOCSO and EIS (employer)", type: "expense", subtype: "opex" },
  { code: "6060", name: "HRD levy", type: "expense", subtype: "opex" },
  { code: "6070", name: "Medical and staff insurance", type: "expense", subtype: "opex" },
  { code: "6080", name: "Training", type: "expense", subtype: "opex" },
  { code: "6090", name: "Staff welfare", type: "expense", subtype: "opex" },
  { code: "6095", name: "Recruitment", type: "expense", subtype: "opex" },
  // 6100 – Premises
  { code: "6110", name: "Rent", type: "expense", subtype: "opex" },
  { code: "6120", name: "Electricity and water", type: "expense", subtype: "opex" },
  { code: "6130", name: "Repairs and maintenance", type: "expense", subtype: "opex" },
  { code: "6140", name: "Cleaning and security", type: "expense", subtype: "opex" },
  { code: "6150", name: "Quit rent and assessment", type: "expense", subtype: "opex" },
  // 6200 – Office and IT
  { code: "6210", name: "Stationery and printing", type: "expense", subtype: "opex" },
  { code: "6220", name: "Phone and internet", type: "expense", subtype: "opex" },
  { code: "6230", name: "Software subscriptions", type: "expense", subtype: "opex" },
  { code: "6240", name: "Postage and courier", type: "expense", subtype: "opex", description: "Includes delivery of customer orders." },
  { code: "6250", name: "Small equipment", type: "expense", subtype: "opex" },
  // 6300 – Travel and vehicles
  { code: "6310", name: "Flights and transport", type: "expense", subtype: "opex" },
  { code: "6320", name: "Accommodation", type: "expense", subtype: "opex" },
  { code: "6330", name: "Meals / per diem", type: "expense", subtype: "opex" },
  { code: "6340", name: "Mileage claims", type: "expense", subtype: "opex" },
  { code: "6350", name: "Fuel, toll and parking", type: "expense", subtype: "opex" },
  { code: "6360", name: "Vehicle maintenance, road tax and insurance", type: "expense", subtype: "opex" },
  // 6400 – Sales and marketing. Accounts in the Marketing group count as marketing spend for ROAS and CPA.
  { code: "6410", name: "Advertising", type: "expense", subtype: "marketing" },
  { code: "6420", name: "Events and exhibitions", type: "expense", subtype: "marketing" },
  { code: "6430", name: "Client entertainment", type: "expense", subtype: "opex" },
  { code: "6440", name: "Gifts and samples", type: "expense", subtype: "marketing", description: "Includes stock given away as samples or gifts, written off from inventory at average cost." },
  { code: "6450", name: "Website and design", type: "expense", subtype: "opex" },
  // 6500 – Professional and compliance
  { code: "6510", name: "Audit and accounting", type: "expense", subtype: "opex" },
  { code: "6520", name: "Tax agent", type: "expense", subtype: "opex" },
  { code: "6530", name: "Legal", type: "expense", subtype: "opex" },
  { code: "6540", name: "Company secretary", type: "expense", subtype: "opex" },
  { code: "6550", name: "Licences and permits", type: "expense", subtype: "opex" },
  { code: "6560", name: "Business insurance", type: "expense", subtype: "opex" },
  // 6600 – Finance and other
  { code: "6610", name: "Bank charges", type: "expense", subtype: "opex" },
  { code: "6615", name: "Payment gateway fees", type: "expense", subtype: "opex", description: "Fees deducted by Shopify Payments and other gateways, posted automatically with each payout." },
  { code: "6620", name: "Loan interest", type: "expense", subtype: "opex" },
  { code: "6630", name: "Foreign exchange loss", type: "expense", subtype: "opex", description: "For manual entries. Automatic exchange differences post to 4910 and 4930." },
  { code: "6640", name: "Depreciation", type: "expense", subtype: "opex" },
  { code: "6650", name: "Bad debts", type: "expense", subtype: "opex" },
  { code: "6660", name: "Donations", type: "expense", subtype: "opex" },
  { code: "6670", name: "Penalties and fines", type: "expense", subtype: "opex" },
  { code: "6690", name: "Miscellaneous", type: "expense", subtype: "opex" },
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
  withholdingPayable: "2390",
  customerCredits: "2400",
  openingEquity: "3900",
  retainedEarnings: "3200",
  sales: "4000",
  returns: "4010",
  discounts: "4020",
  shippingIncome: "4100",
  cogs: "5000",
  shrinkage: "5060",
  returnVariance: "5070",
  gatewayFees: "6615",
  shippingExpense: "6240",
  bankCharges: "6610",
  samplesAndGifts: "6440",
  depreciation: "6640",
  salaries: "6010",
  allowances: "6020",
  bonusCommission: "6030",
  employerEpf: "6040",
  employerSocsoEis: "6050",
  hrdLevy: "6060",
  miscellaneous: "6690",
  fxRealised: "4910",
  assetDisposal: "4920",
  fxUnrealised: "4930",
} as const;

/**
 * Default fixed-asset categories. Lives are management estimates for straight-line depreciation: confirm them
 * with the company's accountant. Tax capital allowances are calculated separately and are not affected.
 */
export const ASSET_CATEGORIES: { name: string; costAccount: string; accumulatedAccount: string; expenseAccount: string; lifeMonths: number }[] = [
  { name: "Computers & IT equipment", costAccount: "1500", accumulatedAccount: "1510", expenseAccount: "6640", lifeMonths: 36 },
  { name: "Office equipment", costAccount: "1500", accumulatedAccount: "1510", expenseAccount: "6640", lifeMonths: 60 },
  { name: "Furniture & fittings", costAccount: "1500", accumulatedAccount: "1510", expenseAccount: "6640", lifeMonths: 60 },
  { name: "Renovation & fit-out", costAccount: "1500", accumulatedAccount: "1510", expenseAccount: "6640", lifeMonths: 60 },
];

/** Control accounts: each is backed by a subledger and may only be posted by its own documents. */
export const CONTROL_ACCOUNTS: readonly string[] = ["1100", "1200", "2000", "2100"];

export const EXPENSE_CATEGORIES: { name: string; accountCode: string; isMarketing?: boolean }[] = [
  { name: "Inventory purchases (settles goods received)", accountCode: "2100" },
  ...CHART_OF_ACCOUNTS.filter((a) => a.type === "expense" && !["5000", "5060", "5070", "7000"].includes(a.code)).map((a) => ({
    name: a.name,
    accountCode: a.code,
    isMarketing: a.subtype === "marketing",
  })),
];

/** Expense accounts that automatic postings use: their code and statement group are fixed and they stay active. */
export const SYSTEM_EXPENSE_CODES: ReadonlySet<string> = new Set([
  ...Object.values(ACC).filter((c) => c.startsWith("5") || c.startsWith("6")),
  "7000",
]);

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

type PayItemSeed = {
  code: string;
  name: string;
  kind: "earning" | "deduction" | "relief";
  epf?: boolean;
  socso?: boolean;
  eis?: boolean;
  hrd?: boolean;
  pcb?: "normal" | "additional" | "exempt";
  accountCode: string;
  isSystem?: boolean;
  note?: string;
};

/**
 * Pay items. The statutory flags follow common practice for each kind of payment; the treatment of a
 * specific payment depends on its nature, so confirm with KWSP/PERKESO/LHDN guidance and edit as needed.
 */
export const PAY_ITEM_TYPES: PayItemSeed[] = [
  { code: "BASIC", name: "Basic salary", kind: "earning", epf: true, socso: true, eis: true, hrd: true, pcb: "normal", accountCode: "6010", isSystem: true },
  { code: "UNPAID", name: "Unpaid leave", kind: "earning", epf: true, socso: true, eis: true, hrd: true, pcb: "normal", accountCode: "6010", isSystem: true, note: "Entered as a negative amount: basic ÷ divisor × unpaid days." },
  { code: "ALLOWANCE", name: "Fixed allowance", kind: "earning", epf: true, socso: true, eis: true, hrd: true, pcb: "normal", accountCode: "6020" },
  { code: "COMMISSION", name: "Commission", kind: "earning", epf: true, socso: true, eis: true, hrd: true, pcb: "normal", accountCode: "6030" },
  { code: "OVERTIME", name: "Overtime", kind: "earning", epf: false, socso: true, eis: true, hrd: false, pcb: "normal", accountCode: "6020", note: "Overtime is generally excluded from EPF wages." },
  { code: "BONUS", name: "Bonus", kind: "earning", epf: true, socso: false, eis: false, hrd: false, pcb: "additional", accountCode: "6030", note: "Additional remuneration for MTD; generally excluded from SOCSO/EIS wages." },
  { code: "ARREARS", name: "Salary arrears", kind: "earning", epf: true, socso: true, eis: true, hrd: true, pcb: "additional", accountCode: "6010" },
  { code: "TRAVEL", name: "Travel allowance", kind: "earning", epf: false, socso: false, eis: false, hrd: false, pcb: "normal", accountCode: "6020", note: "May be tax-exempt up to an annual limit for official duties; set MTD to exempt only if the conditions are met." },
  { code: "REIMBURSE", name: "Expense reimbursement", kind: "earning", pcb: "exempt", accountCode: "6690", isSystem: true, note: "Repays business expenses; not remuneration. Approved claims use their own expense account." },
  { code: "ADVANCE", name: "Salary advance recovery", kind: "deduction", accountCode: "1310", note: "Recovers an advance booked to Other Receivables." },
  { code: "CP38", name: "CP38 additional tax deduction", kind: "deduction", accountCode: "2350", note: "Amount instructed by LHDN on a CP38 notice; remitted with MTD." },
  { code: "OTHER_DED", name: "Other deduction", kind: "deduction", accountCode: "2380" },
  { code: "TP1", name: "TP1 relief claim", kind: "relief", pcb: "exempt", accountCode: "-", isSystem: true, note: "Reliefs declared by the employee on Form TP1; reduces MTD only, not paid." },
];

/** Leave types with Employment Act 1955 minimums (as amended in 2022). Adjust to company policy where it is more generous. */
export const LEAVE_TYPES = [
  { code: "AL", name: "Annual leave", paid: true, entitlement: [{ minYears: 0, days: 8 }, { minYears: 2, days: 12 }, { minYears: 5, days: 16 }], prorate: true, sortOrder: 1, note: "s.60E minimums by completed years of service." },
  { code: "SL", name: "Sick leave", paid: true, entitlement: [{ minYears: 0, days: 14 }, { minYears: 2, days: 18 }, { minYears: 5, days: 22 }], prorate: false, sortOrder: 2, note: "s.60F, when hospitalisation is not necessary." },
  { code: "HL", name: "Hospitalisation leave", paid: true, entitlement: [{ minYears: 0, days: 60 }], prorate: false, sortOrder: 3, note: "s.60F: up to 60 days a year." },
  { code: "ML", name: "Maternity leave", paid: true, entitlement: [{ minYears: 0, days: 98 }], prorate: false, calendarDays: true, gender: "female" as const, sortOrder: 4, note: "s.37: 98 consecutive days; eligibility conditions apply." },
  { code: "PL", name: "Paternity leave", paid: true, entitlement: [{ minYears: 0, days: 7 }], prorate: false, calendarDays: true, gender: "male" as const, sortOrder: 5, note: "s.60FA: 7 consecutive days for married employees meeting the service condition." },
  { code: "UL", name: "Unpaid leave", paid: false, entitlement: null, prorate: false, sortOrder: 9, note: "Deducted from pay at basic ÷ divisor per day." },
];
