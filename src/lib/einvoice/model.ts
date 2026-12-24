/**
 * The ERP's own model of an e-Invoice document, stored on einvoice_documents.payload. Amounts are integer
 * sen so totals always reconcile; ubl.ts turns the model into the MyInvois UBL 2.1 JSON at submission time,
 * and validate.ts checks it against the SDK's field rules before anything is sent.
 */
import { z } from "zod";
import { EINVOICE_KINDS, ID_TYPES } from "./codes";

export const addressSchema = z.object({
  line0: z.string().default(""),
  line1: z.string().default(""),
  line2: z.string().default(""),
  postcode: z.string().default(""),
  city: z.string().default(""),
  /** Malaysian state code 01–17; for other countries the state name or "17". */
  state: z.string().default(""),
  /** ISO 3166-1 alpha-3, e.g. MYS. */
  country: z.string().default(""),
});
export type EinvoiceAddress = z.infer<typeof addressSchema>;

export const partySchema = z.object({
  name: z.string().default(""),
  tin: z.string().default(""),
  /** Registration / identification scheme. */
  idType: z.enum(ID_TYPES).default("BRN"),
  /** The number for idType, or "NA". */
  idNumber: z.string().default(""),
  /** SST registration number, or "NA". */
  sstNo: z.string().default("NA"),
  /** Tourism tax registration number, or "NA". */
  ttxNo: z.string().default("NA"),
  email: z.string().default(""),
  /** E.164, e.g. +60123456789, or "NA" for a consolidated buyer. */
  phone: z.string().default(""),
  /** Supplier only: 5-digit MSIC code and the business activity description. */
  msicCode: z.string().default(""),
  businessActivity: z.string().default(""),
  address: addressSchema.default(addressSchema.parse({})),
});
export type EinvoiceParty = z.infer<typeof partySchema>;

export const lineSchema = z.object({
  /** Classification codes (CLASS list), at least one. */
  classifications: z.array(z.string()).min(1),
  description: z.string(),
  quantity: z.number(),
  /** UN/ECE Rec 20 unit code; C62 = one. */
  unitCode: z.string().default("C62"),
  /** Decimal string: price of one unit excluding tax. */
  unitPrice: z.string(),
  /** Unit price × quantity, before discounts and charges. */
  subtotalSen: z.number().int(),
  discountSen: z.number().int().default(0),
  discountReason: z.string().default(""),
  chargeSen: z.number().int().default(0),
  chargeReason: z.string().default(""),
  /** subtotal − discount + charge. */
  totalExcludingTaxSen: z.number().int(),
  /** Tax type code: 01 sales tax … 06 not applicable, E exemption. */
  taxType: z.string(),
  /** Percentage rate, e.g. 10. Null for not applicable. */
  taxRatePct: z.number().nullable().default(null),
  taxSen: z.number().int().default(0),
  /** Only for tax type E. */
  exemptionReason: z.string().default(""),
  exemptAmountSen: z.number().int().default(0),
  tariffCode: z.string().default(""),
  originCountry: z.string().default(""),
  /** Where the line came from in the ERP (order line, refund, supplier invoice line). Not sent to LHDN. */
  source: z.string().default(""),
});
export type EinvoiceLine = z.infer<typeof lineSchema>;

export const referenceSchema = z.object({
  /** LHDN UUID of the original e-Invoice. */
  uuid: z.string(),
  /** Its e-Invoice code / number. */
  codeNumber: z.string(),
});

export const documentSchema = z.object({
  kind: z.enum(EINVOICE_KINDS),
  /** Document type version: 1.0 is submitted without a digital signature, 1.1 is signed. */
  version: z.enum(["1.0", "1.1"]).default("1.0"),
  codeNumber: z.string(),
  currency: z.string().default("MYR"),
  /** MYR per one unit of currency; required when currency is not MYR. */
  exchangeRate: z.number().nullable().default(null),
  billingPeriod: z.object({ start: z.string(), end: z.string(), frequency: z.string() }).nullable().default(null),
  supplier: partySchema,
  buyer: partySchema,
  lines: z.array(lineSchema),
  /** Original e-Invoices a note adjusts. */
  references: z.array(referenceSchema).default([]),
  /** Supplier's billing reference, e.g. the Shopify order number. */
  billReference: z.string().default(""),
  /** Customs Form No. 1 / 9 references for imported goods, comma separated. */
  customsImportRef: z.string().default(""),
  /** Payment mode code (01 cash … 08 others). */
  paymentMode: z.string().default(""),
  paymentTerms: z.string().default(""),
  /** Rounding added to the amount payable. */
  roundingSen: z.number().int().default(0),
});
export type EinvoiceDocument = z.infer<typeof documentSchema>;

export type TaxSubtotal = { taxType: string; taxableSen: number; taxSen: number; exemptionReason: string };
export type EinvoiceTotals = {
  /** Σ line total excluding tax (UBL LineExtensionAmount). */
  netAmountSen: number;
  /** Invoice-level discounts and charges are not used by the ERP, so excluding tax = net amount. */
  excludingTaxSen: number;
  taxSen: number;
  includingTaxSen: number;
  roundingSen: number;
  payableSen: number;
  taxSubtotals: TaxSubtotal[];
};

/**
 * Totals by the SDK's "Mathematical Mappings": tax per tax type is the sum of line taxes of that type, the
 * taxable amount is the sum of line totals of that type (less any amount exempted), and the invoice tax is
 * the sum of the per-type taxes.
 */
export function computeTotals(doc: Pick<EinvoiceDocument, "lines" | "roundingSen">): EinvoiceTotals {
  const net = doc.lines.reduce((a, l) => a + l.totalExcludingTaxSen, 0);
  const byType = new Map<string, TaxSubtotal>();
  for (const l of doc.lines) {
    const key = l.taxType === "E" ? `E|${l.exemptionReason}` : l.taxType;
    const t = byType.get(key) ?? { taxType: l.taxType, taxableSen: 0, taxSen: 0, exemptionReason: l.taxType === "E" ? l.exemptionReason : "" };
    t.taxableSen += l.taxType === "E" ? l.exemptAmountSen || l.totalExcludingTaxSen : l.totalExcludingTaxSen;
    t.taxSen += l.taxSen;
    byType.set(key, t);
  }
  const taxSubtotals = [...byType.values()];
  const tax = taxSubtotals.reduce((a, t) => a + t.taxSen, 0);
  const including = net + tax;
  return { netAmountSen: net, excludingTaxSen: net, taxSen: tax, includingTaxSen: including, roundingSen: doc.roundingSen, payableSen: including + doc.roundingSen, taxSubtotals };
}

/** A line from amounts in sen. unitPrice is derived from the subtotal so unit price × quantity reconciles. */
export function makeLine(input: {
  classifications: string[];
  description: string;
  quantity: number;
  subtotalSen: number;
  discountSen?: number;
  discountReason?: string;
  taxType: string;
  taxRatePct?: number | null;
  taxSen?: number;
  unitCode?: string;
  source?: string;
}): EinvoiceLine {
  const discount = input.discountSen ?? 0;
  const qty = input.quantity || 1;
  return lineSchema.parse({
    classifications: input.classifications,
    description: input.description,
    quantity: qty,
    unitCode: input.unitCode ?? "C62",
    unitPrice: unitPriceOf(input.subtotalSen, qty),
    subtotalSen: input.subtotalSen,
    discountSen: discount,
    discountReason: discount ? (input.discountReason ?? "Discount") : "",
    totalExcludingTaxSen: input.subtotalSen - discount,
    taxType: input.taxType,
    taxRatePct: input.taxRatePct ?? null,
    taxSen: input.taxSen ?? 0,
    source: input.source ?? "",
  });
}

/** Unit price as a decimal string with as many places (2–6) as the division needs. */
export function unitPriceOf(subtotalSen: number, quantity: number): string {
  const v = subtotalSen / 100 / quantity;
  for (let dp = 2; dp <= 6; dp++) {
    const s = v.toFixed(dp);
    if (Math.abs(Number(s) * quantity * 100 - subtotalSen) < 0.5) return trimZeros(s, 2);
  }
  return trimZeros(v.toFixed(6), 2);
}

const trimZeros = (s: string, min: number) => {
  const [i, f = ""] = s.split(".");
  let frac = f.replace(/0+$/, "");
  if (frac.length < min) frac = frac.padEnd(min, "0");
  return `${i}.${frac}`;
};
