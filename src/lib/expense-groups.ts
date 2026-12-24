/**
 * Headings of the expense chart, by the first two digits of the account code (5000 – Cost of sales, 6100 – Premises…).
 * Used to group expense accounts and categories on screen; the statements group by each account's statement group.
 */
export const EXPENSE_GROUPS: { prefix: string; code: string; label: string }[] = [
  { prefix: "50", code: "5000", label: "Cost of sales" },
  { prefix: "60", code: "6000", label: "Staff costs" },
  { prefix: "61", code: "6100", label: "Premises" },
  { prefix: "62", code: "6200", label: "Office and IT" },
  { prefix: "63", code: "6300", label: "Travel and vehicles" },
  { prefix: "64", code: "6400", label: "Sales and marketing" },
  { prefix: "65", code: "6500", label: "Professional and compliance" },
  { prefix: "66", code: "6600", label: "Finance and other" },
];

const OTHER = { prefix: "", code: "", label: "Other" };

/** The heading an account code falls under; codes outside the eight headings are "Other". */
export function expenseGroupFor(code: string) {
  return EXPENSE_GROUPS.find((g) => code.startsWith(g.prefix)) ?? OTHER;
}

/** The statement group a new expense account gets from its code and whether it is marketing spend. */
export function expenseSubtypeFor(code: string, isMarketing: boolean): "cogs" | "marketing" | "opex" {
  if (code.startsWith("5")) return "cogs";
  return isMarketing ? "marketing" : "opex";
}
