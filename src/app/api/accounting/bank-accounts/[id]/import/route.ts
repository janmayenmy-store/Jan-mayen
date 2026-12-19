import { z } from "zod";
import { route, zUuid } from "@/lib/api";
import { importBankStatement, parseBankCsv } from "@/lib/services/accounting";

const mapping = z
  .object({
    date: z.string().min(1, "Choose the date column"),
    description: z.string().min(1, "Choose the description column"),
    reference: z.string().optional().nullable(),
    amount: z.string().optional().nullable(),
    moneyIn: z.string().optional().nullable(),
    moneyOut: z.string().optional().nullable(),
    balance: z.string().optional().nullable(),
    dateFormat: z.enum(["YYYY-MM-DD", "DD/MM/YYYY", "MM/DD/YYYY", "DD-MM-YYYY", "DD MMM YYYY"]),
  })
  .refine((m) => m.amount || m.moneyIn || m.moneyOut, { message: "Choose an amount column, or money-in and money-out columns", path: ["amount"] })
  .transform((m) => ({
    date: m.date,
    description: m.description,
    reference: m.reference || undefined,
    amount: m.amount || undefined,
    moneyIn: m.amount ? undefined : m.moneyIn || undefined,
    moneyOut: m.amount ? undefined : m.moneyOut || undefined,
    balance: m.balance || undefined,
    dateFormat: m.dateFormat,
  }));

const body = z.object({
  /** CSV text as exported by the bank. 5 MB is several years of a small business's statement lines. */
  text: z.string().min(1, "Choose a file").max(5_000_000, "The file is larger than 5 MB; split it by period"),
  mapping,
  dryRun: z.boolean().optional(),
});

/**
 * Bank statement CSV import. With dryRun the file is parsed with the chosen mapping and a preview is returned;
 * nothing is stored. Re-importing an overlapping statement never duplicates lines.
 */
export const POST = route({ permission: "accounting.manage", body }, async ({ params, body, user }) => {
  const bankAccountId = zUuid.parse(params.id);
  if (body.dryRun) {
    const { lines, errors } = parseBankCsv(body.text, body.mapping);
    return { preview: lines.slice(0, 8), rows: lines.length, errors: errors.slice(0, 10), errorCount: errors.length, moneyIn: lines.filter((l) => l.amount > 0).reduce((a, l) => a + l.amount, 0), moneyOut: lines.filter((l) => l.amount < 0).reduce((a, l) => a + l.amount, 0) };
  }
  const res = await importBankStatement(user.id, bankAccountId, body.text, body.mapping);
  return { ...res, message: `Imported ${res.imported} line${res.imported === 1 ? "" : "s"}${res.duplicates ? `, ${res.duplicates} already imported` : ""}${res.skipped.length ? `, ${res.skipped.length} skipped` : ""}.` };
});
