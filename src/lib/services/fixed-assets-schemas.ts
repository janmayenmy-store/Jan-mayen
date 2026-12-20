import { z } from "zod";
import { optDate, optNum, optText, optUuid, reqDate, reqText } from "@/lib/form-schemas";

/** Request schemas for the fixed-asset APIs. Blank form values arrive as null. */

const month = z
  .string()
  .regex(/^\d{4}-\d{2}(-\d{2})?$/, "Use YYYY-MM")
  .nullish()
  .or(z.literal("").transform(() => null))
  .transform((v) => v ?? null);

export const ASSET_SCHEMA = z.object({
  name: reqText(200),
  description: optText(1000),
  categoryId: z.string().uuid("Choose a category"),
  serialNo: optText(100),
  location: optText(200),
  supplierId: optUuid,
  acquisitionDate: optDate.transform((v) => v ?? ""),
  depreciationStart: month,
  cost: optNum(100_000_000),
  residualValue: optNum(100_000_000),
  usefulLifeMonths: z.number().int().min(1).max(600).nullish(),
  funding: z.enum(["bank", "supplier_invoice", "existing", "opening"], { message: "Choose how the asset was paid for" }),
  bankAccountId: optUuid,
  supplierInvoiceLineId: optUuid,
  openingAccumulated: optNum(100_000_000),
  openingThrough: month,
  openingDate: optDate,
});

export const DISPOSE_SCHEMA = z.object({
  date: reqDate,
  proceeds: optNum(100_000_000),
  bankAccountId: optUuid,
  note: optText(500),
});

export const REASON_SCHEMA = z.object({ reason: reqText(300, 3) });

export const RUN_SCHEMA = z.object({ period: z.string().regex(/^\d{4}-\d{2}$/, "Choose a month") });

export const CATEGORY_SCHEMA = z.object({
  name: reqText(100),
  costAccountCode: reqText(10),
  accumulatedAccountCode: reqText(10),
  expenseAccountCode: reqText(10),
  defaultLifeMonths: z.number().int().min(1).max(600),
});

export const CATEGORY_UPDATE_SCHEMA = z.object({
  // Coerced: the register page asks for the life in a text prompt.
  defaultLifeMonths: z.coerce.number("Enter a number of months").int("Enter whole months").min(1).max(600).optional(),
  isActive: z.boolean().optional(),
});
