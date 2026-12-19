import { z } from "zod";

/** Zod helpers for values posted by the ERP's forms: blank inputs arrive as null or "". */
export const optText = (max = 200) =>
  z
    .string()
    .trim()
    .max(max)
    .nullish()
    .transform((v) => (v ? v : null));

export const reqText = (max = 200, min = 1) => z.string().trim().min(min, "Required").max(max);

export const optDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD")
  .nullish()
  .or(z.literal("").transform(() => null))
  .transform((v) => v ?? null);

export const reqDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD");

export const optUuid = z
  .string()
  .uuid()
  .nullish()
  .or(z.literal("").transform(() => null))
  .transform((v) => v ?? null);

/** A blank number input is treated as zero. */
export const num0 = (max = 1e9, min = 0) =>
  z
    .number()
    .min(min)
    .max(max)
    .nullish()
    .transform((v) => v ?? 0);

export const optNum = (max = 1e9, min = 0) =>
  z
    .number()
    .min(min)
    .max(max)
    .nullish()
    .transform((v) => (v === undefined ? null : v));
