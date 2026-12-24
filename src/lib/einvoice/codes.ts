/**
 * LHDN MyInvois code tables, copied from the official SDK (sdk.myinvois.hasil.gov.my/codes/, downloaded
 * 24 Dec 2026, SDK 1.0 update of 25 Sep 2026). Each file is [code, description] pairs. When LHDN publishes
 * a new list, replace the JSON file; nothing else needs to change.
 */
import classifications from "./codes/classifications.json";
import countries from "./codes/countries.json";
import currencies from "./codes/currencies.json";
import einvoiceTypes from "./codes/einvoice-types.json";
import msic from "./codes/msic.json";
import paymentMethods from "./codes/payment-methods.json";
import states from "./codes/states.json";
import taxTypes from "./codes/tax-types.json";
import units from "./codes/units.json";

type Pairs = [string, string][];
const toMap = (rows: unknown) => new Map(rows as Pairs);

export const CODE_TABLES = {
  einvoiceTypes: toMap(einvoiceTypes),
  taxTypes: toMap(taxTypes),
  paymentMethods: toMap(paymentMethods),
  states: toMap(states),
  classifications: toMap(classifications),
  countries: toMap(countries),
  currencies: toMap(currencies),
  msic: toMap(msic),
  units: toMap(units),
} as const;

export type CodeTable = keyof typeof CODE_TABLES;

export const codeName = (table: CodeTable, code: string | null | undefined) => (code ? (CODE_TABLES[table].get(code) ?? null) : null);
export const isCode = (table: CodeTable, code: string | null | undefined) => !!code && CODE_TABLES[table].has(code);

/** Options for a select box: [{ value, label }]. */
export const codeOptions = (table: CodeTable, withCode = true) =>
  [...CODE_TABLES[table].entries()].map(([value, name]) => ({ value, label: withCode ? `${value} · ${name}` : name }));

/** e-Invoice type codes (SDK "e-Invoice Types"). */
export const TYPE_CODES = {
  invoice: "01",
  credit_note: "02",
  debit_note: "03",
  refund_note: "04",
  self_billed_invoice: "11",
  self_billed_credit_note: "12",
  self_billed_debit_note: "13",
  self_billed_refund_note: "14",
} as const;
export type EinvoiceKind = keyof typeof TYPE_CODES;
export const EINVOICE_KINDS = Object.keys(TYPE_CODES) as EinvoiceKind[];

export const KIND_LABELS: Record<EinvoiceKind, string> = {
  invoice: "Invoice",
  credit_note: "Credit note",
  debit_note: "Debit note",
  refund_note: "Refund note",
  self_billed_invoice: "Self-billed invoice",
  self_billed_credit_note: "Self-billed credit note",
  self_billed_debit_note: "Self-billed debit note",
  self_billed_refund_note: "Self-billed refund note",
};

export const isSelfBilled = (k: EinvoiceKind) => k.startsWith("self_billed_");
/** Credit, debit and refund notes must name the e-Invoice they adjust. */
export const isNote = (k: EinvoiceKind) => k !== "invoice" && k !== "self_billed_invoice";
/** The invoice kind a note may refer to: normal notes refer to normal invoices, self-billed to self-billed. */
export const originalKindFor = (k: EinvoiceKind): EinvoiceKind => (isSelfBilled(k) ? "self_billed_invoice" : "invoice");

/**
 * General TINs that stand in for a party without a Malaysian TIN, as the SDK's taxpayer validator messages
 * (ERR208–ERR237) describe them. The full rules are in LHDN's e-Invoice Specific Guideline.
 */
export const GENERAL_TIN = {
  /** General public: consolidated e-Invoices, and Malaysian individuals who give only their MyKad / MyTentera (ERR222, ERR236). */
  generalPublic: "EI00000000010",
  /** Foreign buyer; never a foreign supplier (ERR208, ERR211). */
  foreignBuyer: "EI00000000020",
  /** Foreign supplier, and only in the supplier field of a self-billed e-Invoice (ERR220, ERR229). */
  foreignSupplier: "EI00000000030",
} as const;
export const GENERAL_TINS: ReadonlySet<string> = new Set(Object.values(GENERAL_TIN));

export const ID_TYPES = ["BRN", "NRIC", "PASSPORT", "ARMY"] as const;
export type IdType = (typeof ID_TYPES)[number];
export const ID_TYPE_LABELS: Record<IdType, string> = {
  BRN: "Business registration number",
  NRIC: "MyKad / MyPR / MyKAS number",
  PASSPORT: "Passport number",
  ARMY: "MyTentera number",
};

/** Classification codes this business is likely to use, listed first in pickers. */
export const COMMON_CLASSIFICATIONS = ["004", "022", "008", "035", "034", "036", "037", "044"];

/** MSIC "00000 NOT APPLICABLE", used for a supplier party with no Malaysian MSIC code (for example a foreign supplier on a self-billed e-Invoice). */
export const MSIC_NOT_APPLICABLE = "00000";
