import { z } from "zod";
import { optText, reqDate } from "@/lib/form-schemas";

/** Request schemas for exchange rates and revaluation. */

export const RATE_SCHEMA = z.object({
  currency: z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/, "Use a three-letter currency code such as USD"),
  rateDate: reqDate,
  rate: z.number({ message: "Enter the rate" }).positive("The rate must be more than zero").max(100_000),
  note: optText(200),
});

export const RATE_IMPORT_SCHEMA = z.object({ text: z.string().min(1, "Choose a CSV file").max(2_000_000, "The file is too large") });

export const REVALUATION_SCHEMA = z.object({ month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "Choose the month") });

export const REVALUATION_CANCEL_SCHEMA = z.object({ reason: z.string().trim().min(3, "Give a reason").max(300) });
