/**
 * Builds e-Invoice parties from the ERP's records: the company (Settings → Company and Settings → e-Invoice),
 * customers (their TIN and the e-Invoice details they gave), and suppliers. Nothing is invented: a value the
 * ERP does not hold is left blank, and validation then says what to fill in.
 */
import { z } from "zod";
import type { Settings } from "@/lib/settings";
import { GENERAL_TIN, ID_TYPES, MSIC_NOT_APPLICABLE, codeName, isCode } from "./codes";
import { partySchema, type EinvoiceAddress, type EinvoiceParty } from "./model";

/** What staff record on a customer or supplier for e-Invoices, beyond the record's own fields. */
const text = (max: number) => z.preprocess((v) => (v == null ? "" : typeof v === "string" ? v.trim() : v), z.string().max(max));
const profileAddress = z.object({
  line0: text(150),
  line1: text(150),
  line2: text(150),
  postcode: text(20),
  city: text(50),
  state: text(50),
  country: z.preprocess((v) => (v == null ? "" : String(v).trim().toUpperCase()), z.string().max(3)),
});
export const profileSchema = z.object({
  /** Name as registered, when it differs from the record's name. */
  name: text(300),
  idType: z.preprocess((v) => (v == null || v === "" ? "BRN" : v), z.enum(ID_TYPES)),
  idNumber: z.preprocess((v) => (v == null ? "" : String(v).trim().toUpperCase()), z.string().max(30)),
  sstNo: text(35),
  email: text(320),
  phone: text(30),
  msicCode: text(5),
  businessActivity: text(300),
  address: z.preprocess((v) => v ?? {}, profileAddress),
});
export type EinvoiceProfile = z.infer<typeof profileSchema>;
export const readProfile = (v: unknown): EinvoiceProfile => profileSchema.parse(v ?? {});

/** Malaysian state codes by Shopify province name (and common spellings). */
const STATE_BY_NAME: Record<string, string> = {
  johor: "01",
  kedah: "02",
  kelantan: "03",
  melaka: "04",
  malacca: "04",
  "negeri sembilan": "05",
  pahang: "06",
  "pulau pinang": "07",
  penang: "07",
  perak: "08",
  perlis: "09",
  selangor: "10",
  terengganu: "11",
  sabah: "12",
  sarawak: "13",
  "kuala lumpur": "14",
  "wilayah persekutuan kuala lumpur": "14",
  labuan: "15",
  "wilayah persekutuan labuan": "15",
  putrajaya: "16",
  "wilayah persekutuan putrajaya": "16",
};

/** ISO 3166 alpha-2 → alpha-3 for the countries this business is likely to deal with. Others must be entered. */
const ALPHA3: Record<string, string> = {
  MY: "MYS", SG: "SGP", ID: "IDN", TH: "THA", BN: "BRN", PH: "PHL", VN: "VNM", KH: "KHM", MM: "MMR", LA: "LAO",
  CN: "CHN", HK: "HKG", MO: "MAC", TW: "TWN", JP: "JPN", KR: "KOR", IN: "IND", BD: "BGD", PK: "PAK", LK: "LKA",
  AU: "AUS", NZ: "NZL", US: "USA", CA: "CAN", GB: "GBR", IE: "IRL", DE: "DEU", FR: "FRA", NL: "NLD", BE: "BEL",
  IT: "ITA", ES: "ESP", PT: "PRT", CH: "CHE", SE: "SWE", DK: "DNK", NO: "NOR", FI: "FIN", AT: "AUT", PL: "POL",
  AE: "ARE", SA: "SAU", QA: "QAT", TR: "TUR",
};

export function countryAlpha3(code: string | null | undefined): string {
  if (!code) return "";
  const c = code.trim().toUpperCase();
  if (c.length === 3) return isCode("countries", c) ? c : "";
  return ALPHA3[c] ?? "";
}

export function stateCode(name: string | null | undefined, country: string): string {
  if (!name) return "";
  const n = name.trim();
  if (country === "MYS") {
    if (/^(0[1-9]|1[0-7])$/.test(n)) return n;
    return STATE_BY_NAME[n.toLowerCase()] ?? "";
  }
  return n;
}

/**
 * Phone in E.164 without spaces. A Malaysian number written locally (012-345 6789) becomes +60123456789; a
 * number already in international form keeps its country code. Anything else is returned cleaned but
 * unchanged, for validation to report.
 */
export function normalisePhone(raw: string | null | undefined, country = "MYS"): string {
  if (!raw) return "";
  const s = raw.trim().replace(/[\s\-().]/g, "");
  if (s.startsWith("+")) return s;
  if (s.startsWith("00")) return `+${s.slice(2)}`;
  if (country === "MYS" && s.startsWith("60")) return `+${s}`;
  if (country === "MYS" && s.startsWith("0")) return `+60${s.slice(1)}`;
  return s;
}

const filled = (...values: (string | null | undefined)[]) => values.find((v) => v && v.trim())?.trim() ?? "";

/** JAN MAYEN as the supplier on its own e-Invoices, or as the buyer on self-billed ones. */
export function companyParty(company: Settings<"company">, einvoice: Settings<"einvoice">): EinvoiceParty {
  const address: EinvoiceAddress = { ...einvoice.address, state: stateCode(einvoice.address.state, einvoice.address.country) };
  return partySchema.parse({
    name: company.legalName,
    tin: company.tin.trim().toUpperCase(),
    idType: einvoice.supplierIdType,
    idNumber: company.registrationNo.trim(),
    sstNo: filled(company.sstNo) || "NA",
    ttxNo: filled(einvoice.ttxNo) || "NA",
    email: company.email.trim(),
    phone: normalisePhone(company.phone, address.country),
    msicCode: company.msicCode.trim(),
    businessActivity: filled(codeName("msic", company.msicCode.trim()) ?? "", company.businessActivity),
    address,
  });
}

/** The general-public buyer of a consolidated e-Invoice, as in LHDN's consolidated sample. */
export function generalPublicBuyer(): EinvoiceParty {
  return partySchema.parse({
    name: "General Public",
    tin: GENERAL_TIN.generalPublic,
    idType: "BRN",
    idNumber: "NA",
    sstNo: "NA",
    phone: "NA",
    email: "",
    address: { line0: "NA", state: "17", country: "MYS" },
  });
}

type CustomerRow = {
  firstName: string | null;
  lastName: string | null;
  email: string | null;
  phone: string | null;
  city: string | null;
  state: string | null;
  postcode: string | null;
  countryCode: string | null;
  taxId: string | null;
  einvoiceProfile: unknown;
};

/** A customer who asked for an individual e-Invoice. The profile's values win over the Shopify record's. */
export function customerParty(c: CustomerRow): EinvoiceParty {
  const p = readProfile(c.einvoiceProfile);
  const country = filled(p.address.country) || countryAlpha3(c.countryCode);
  return partySchema.parse({
    name: filled(p.name, [c.firstName, c.lastName].filter(Boolean).join(" ")),
    tin: filled(c.taxId).toUpperCase(),
    idType: p.idType,
    idNumber: p.idNumber.trim(),
    sstNo: filled(p.sstNo) || "NA",
    email: filled(p.email, c.email),
    phone: normalisePhone(filled(p.phone, c.phone), country || "MYS"),
    address: {
      line0: p.address.line0,
      line1: p.address.line1,
      line2: p.address.line2,
      postcode: filled(p.address.postcode, c.postcode),
      city: filled(p.address.city, c.city),
      state: stateCode(filled(p.address.state, c.state), country),
      country,
    },
  });
}

type SupplierRow = {
  name: string;
  email: string | null;
  phone: string | null;
  address: string | null;
  country: string | null;
  taxId: string | null;
  businessRegNo: string | null;
  sstNo: string | null;
  einvoiceProfile: unknown;
};

/** A supplier on a self-billed e-Invoice. A foreign supplier without a Malaysian TIN uses EI00000000030. */
export function supplierParty(s: SupplierRow): EinvoiceParty {
  const p = readProfile(s.einvoiceProfile);
  const country = filled(p.address.country) || countryAlpha3(s.country);
  const foreign = !!country && country !== "MYS";
  const tin = filled(s.taxId).toUpperCase() || (foreign ? GENERAL_TIN.foreignSupplier : "");
  return partySchema.parse({
    name: filled(p.name, s.name),
    tin,
    idType: p.idType,
    idNumber: filled(p.idNumber, p.idType === "BRN" ? s.businessRegNo : "") || (foreign && p.idType === "BRN" ? "NA" : ""),
    sstNo: filled(p.sstNo, s.sstNo) || "NA",
    email: filled(p.email, s.email),
    phone: normalisePhone(filled(p.phone, s.phone), country || "MYS"),
    msicCode: filled(p.msicCode) || (foreign ? MSIC_NOT_APPLICABLE : ""),
    businessActivity: filled(p.businessActivity) || (foreign ? "NOT APPLICABLE" : ""),
    address: {
      line0: filled(p.address.line0, s.address),
      line1: p.address.line1,
      line2: p.address.line2,
      postcode: p.address.postcode,
      city: p.address.city,
      state: stateCode(p.address.state, country) || (foreign ? "17" : ""),
      country,
    },
  });
}
