import { z } from "zod";
import { route, tableResponse, zFormat } from "@/lib/api";
import { formatPeriod, parsePeriod } from "@/lib/dates";
import { listExpenses } from "@/lib/services/accounting-queries";

const query = z.object({
  period: z.string().optional(),
  from: z.string().optional(),
  to: z.string().optional(),
  category: z.string().uuid().optional(),
  status: z.enum(["posted", "void"]).optional(),
  q: z.string().max(100).optional(),
  format: zFormat.default("csv"),
});

export const GET = route({ permission: "accounting.view", query }, async ({ query }) => {
  const p = parsePeriod(query, "mtd");
  const { rows } = await listExpenses({ ...query, from: p.start, to: p.end, page: 1, pageSize: 100_000 });
  return tableResponse(
    {
      name: "Expenses",
      columns: [
        { key: "expenseNo", label: "Expense", width: 14 },
        { key: "date", label: "Date", format: "date" },
        { key: "category", label: "Category", width: 22 },
        { key: "accountCode", label: "Account", width: 8 },
        { key: "payee", label: "Payee", width: 20 },
        { key: "description", label: "Description", width: 30 },
        { key: "amount", label: "Amount ex tax (RM)", format: "money" },
        { key: "tax", label: "Tax (RM)", format: "money" },
        { key: "total", label: "Total posted (RM)", format: "money" },
        { key: "paymentMethod", label: "Paid by", width: 10 },
        { key: "bank", label: "Bank / card", width: 16 },
        { key: "reference", label: "Reference", width: 16 },
        { key: "status", label: "Status", width: 8 },
      ],
      rows,
    },
    query.format,
    {
      title: "Expenses",
      fileBase: "expenses",
      meta: [{ label: "Period", value: formatPeriod(p) }],
      notes: ["Purchase tax (SST) paid is not recoverable, so the total including tax is posted to the expense account.", "Void expenses are listed for the audit trail and are not in the ledger totals."],
    },
  );
});
