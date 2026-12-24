/**
 * Checks an e-Invoice against the MyInvois SDK's field rules before it is submitted: mandatory fields and
 * lengths from the document type pages, code lists, the "Mathematical Mappings", the date and character
 * limits announced in the SDK release notes, and the general-TIN and state-code rules that the validators
 * report as ERR2xx and CV316/CV317. MyInvois still runs its own validation after submission; this catches
 * what the ERP can know beforehand so a document is not sent only to be rejected.
 */
import { CODE_TABLES, GENERAL_TIN, GENERAL_TINS, isCode, isNote, isSelfBilled } from "./codes";
import { computeTotals, type EinvoiceAddress, type EinvoiceDocument, type EinvoiceParty } from "./model";

export type Issue = { level: "error" | "warning"; field: string; message: string };

const MAX_AMOUNT_DIGITS = 26;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const PRINTABLE = /^[\x20-\x7E\u00A0-\u024F\u2018-\u201D]*$/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
/** E.164: an optional "+", the country code (never starting with 0), up to 15 digits, no spaces. */
const PHONE = /^\+?[1-9]\d{7,14}$/;

export function validateDocument(doc: EinvoiceDocument): Issue[] {
  const issues: Issue[] = [];
  const err = (field: string, message: string) => issues.push({ level: "error", field, message });
  const warn = (field: string, message: string) => issues.push({ level: "warning", field, message });
  const consolidated = doc.buyer.tin === GENERAL_TIN.generalPublic && doc.lines.length > 0 && doc.lines.every((l) => l.classifications.includes("004"));

  if (!doc.codeNumber.trim()) err("codeNumber", "The e-Invoice number is missing");
  if (doc.codeNumber.length > 50) err("codeNumber", "The e-Invoice number is longer than 50 characters");

  if (!isCode("currencies", doc.currency)) err("currency", `Currency ${doc.currency} is not in LHDN's currency list`);
  if (doc.currency !== "MYR" && !(doc.exchangeRate && doc.exchangeRate > 0)) err("exchangeRate", `An exchange rate to MYR is required for a ${doc.currency} document`);

  if (doc.billingPeriod) {
    if (!DATE.test(doc.billingPeriod.start) || !DATE.test(doc.billingPeriod.end)) err("billingPeriod", "Billing period dates must be YYYY-MM-DD");
    if (doc.billingPeriod.frequency.length > 50) err("billingPeriod", "Billing frequency is longer than 50 characters");
  }
  if (doc.paymentMode && !isCode("paymentMethods", doc.paymentMode)) err("paymentMode", `Payment mode ${doc.paymentMode} is not in LHDN's list`);
  if (doc.paymentTerms.length > 300) err("paymentTerms", "Payment terms are longer than 300 characters");
  if (doc.billReference.length > 150) err("billReference", "The bill reference is longer than 150 characters");
  if (doc.customsImportRef.length > 1000) err("customsImportRef", "Customs form references are longer than 1,000 characters");

  party(doc.supplier, "supplier", { supplier: true, consolidated: false, selfBilled: isSelfBilled(doc.kind) }, err);
  party(doc.buyer, "buyer", { supplier: false, consolidated, selfBilled: isSelfBilled(doc.kind) }, err);

  // General TINs (taxpayer validator ERR208–ERR237).
  const sTin = doc.supplier.tin;
  if (sTin === GENERAL_TIN.generalPublic) err("supplier.tin", "The supplier cannot be the general public TIN EI00000000010 (ERR217)");
  if (sTin === GENERAL_TIN.foreignBuyer) err("supplier.tin", "EI00000000020 is for foreign buyers, not suppliers (ERR208)");
  if (sTin === GENERAL_TIN.foreignSupplier && !isSelfBilled(doc.kind)) err("supplier.tin", "EI00000000030 is only allowed for the supplier of a self-billed e-Invoice (ERR220)");
  if (sTin === GENERAL_TIN.foreignSupplier && doc.supplier.address.country === "MYS") err("supplier.tin", "EI00000000030 is only for foreign suppliers (ERR229)");
  const bTin = doc.buyer.tin;
  if (bTin === GENERAL_TIN.foreignSupplier) err("buyer.tin", "EI00000000030 is only allowed for a supplier (ERR220)");
  if (bTin === GENERAL_TIN.generalPublic) {
    const realId = doc.buyer.idNumber && doc.buyer.idNumber !== "NA";
    if (realId && !["NRIC", "ARMY"].includes(doc.buyer.idType)) err("buyer.idType", "With the general public TIN, only a MyKad or MyTentera number may be given (ERR222)");
    if (!realId && !consolidated) err("buyer.tin", "The general public TIN with no ID number is only for consolidated e-Invoices, classification 004 (ERR236)");
  }

  if (isNote(doc.kind)) {
    if (!doc.references.length) err("references", "A credit, debit or refund note must name the e-Invoice it adjusts");
    for (const r of doc.references) if (!r.uuid || !r.codeNumber) err("references", "Each original e-Invoice needs its LHDN UUID and its number");
  } else if (doc.references.length) {
    err("references", "Only credit, debit and refund notes refer to an original e-Invoice");
  }

  if (!doc.lines.length) err("lines", "The document has no lines");
  doc.lines.forEach((l, i) => {
    const f = `lines[${i + 1}]`;
    if (!l.classifications.length) err(f, "A classification code is required");
    for (const c of l.classifications) if (!isCode("classifications", c)) err(f, `Classification ${c} is not in LHDN's list`);
    if (!l.description.trim()) err(f, "The description is missing");
    if (l.description.length > 300) err(f, "The description is longer than 300 characters");
    if (!(l.quantity > 0)) err(f, "The quantity must be more than zero");
    if (!isCode("units", l.unitCode)) err(f, `Unit ${l.unitCode} is not in LHDN's unit list`);
    if (Math.abs(Number(l.unitPrice) * l.quantity * 100 - l.subtotalSen) >= 1) err(f, "Unit price × quantity does not equal the subtotal");
    if (l.subtotalSen - l.discountSen + l.chargeSen !== l.totalExcludingTaxSen) err(f, "Subtotal − discount + charge does not equal the total excluding tax");
    for (const [name, sen] of [["subtotal", l.subtotalSen], ["discount", l.discountSen], ["charge", l.chargeSen], ["tax", l.taxSen], ["total", l.totalExcludingTaxSen]] as const) {
      if (sen < 0) err(f, `The ${name} cannot be negative; use a credit or refund note to reduce an amount`);
      if (digits(sen) > MAX_AMOUNT_DIGITS) err(f, `The ${name} has more than ${MAX_AMOUNT_DIGITS} digits`);
    }
    if (!l.taxType) err(f, "Choose the tax type");
    else if (!isCode("taxTypes", l.taxType)) err(f, `Tax type ${l.taxType} is not in LHDN's list`);
    if (l.taxType === "06" && l.taxSen !== 0) err(f, "Tax type 06 (not applicable) cannot carry tax");
    if (l.taxSen > 0 && l.taxRatePct === null) err(f, "Enter the tax rate of a taxed line");
    if (l.taxSen > 0 && l.taxRatePct !== null && Math.abs((l.totalExcludingTaxSen * l.taxRatePct) / 100 - l.taxSen) >= Math.max(2, l.quantity)) {
      warn(f, `The tax (${(l.taxSen / 100).toFixed(2)}) is not ${l.taxRatePct}% of the line total; check the rate`);
    }
    if (l.taxType === "E") {
      if (!l.exemptionReason.trim()) err(f, "A tax exemption needs its reason, e.g. the exemption certificate number");
      if (!/^[A-Za-z0-9 .,()\-/:]*$/.test(l.exemptionReason)) err(f, "The exemption reason may only use letters, numbers and . - , ( )");
      if (l.exemptionReason.length > 300) err(f, "The exemption reason is longer than 300 characters");
    }
    if (l.tariffCode && !/^[0-9.]{1,12}$/.test(l.tariffCode)) err(f, "The tariff code may only use digits and full stops, up to 12 characters");
    if (l.originCountry && !isCode("countries", l.originCountry)) err(f, `Country of origin ${l.originCountry} is not in LHDN's list`);
  });

  const t = computeTotals(doc);
  if (t.payableSen < 0) err("totals", "The amount payable is negative");
  if (doc.version === "1.0") warn("version", "Version 1.0 is submitted without a digital signature. LHDN accepts it until it announces the retirement of version 1.0.");
  return issues;
}

function party(
  p: EinvoiceParty,
  who: "supplier" | "buyer",
  ctx: { supplier: boolean; consolidated: boolean; selfBilled: boolean },
  err: (field: string, message: string) => void,
) {
  const f = (k: string) => `${who}.${k}`;
  const label = who === "supplier" ? "Supplier" : "Buyer";
  if (!p.name.trim()) err(f("name"), `${label}'s name is missing`);
  if (p.name.length > 300) err(f("name"), `${label}'s name is longer than 300 characters`);
  if (!p.tin.trim()) err(f("tin"), `${label}'s TIN is missing`);
  if (p.tin.length > 14) err(f("tin"), `${label}'s TIN is longer than 14 characters`);
  if (p.tin && !/^[A-Z0-9]+$/.test(p.tin)) err(f("tin"), `${label}'s TIN may only contain capital letters and digits, with no spaces or hidden characters (ERR256)`);
  if (!p.idNumber.trim()) err(f("idNumber"), `${label}'s ${p.idType} number is missing (use NA only where LHDN allows it)`);
  if (p.idType === "PASSPORT" && p.idNumber.length > 12) err(f("idNumber"), "A passport number may be at most 12 characters");
  if (p.idType === "NRIC" && p.idNumber !== "NA" && !/^\d{12}$/.test(p.idNumber)) err(f("idNumber"), "A MyKad number has 12 digits, without dashes");
  if (p.sstNo.length > 35 || !/^[A-Za-z0-9;\-]*$/.test(p.sstNo)) err(f("sstNo"), `${label}'s SST number may only use letters, digits, - and ; (at most 35 characters), or NA`);
  if (p.ttxNo.length > 17 || !/^[A-Za-z0-9\-]*$/.test(p.ttxNo)) err(f("ttxNo"), `${label}'s tourism tax number is not valid`);
  if (p.email && (p.email.length > 320 || (p.email !== "NA" && !EMAIL.test(p.email)))) err(f("email"), `${label}'s e-mail address is not valid`);
  const phoneNa = p.phone === "NA" && ctx.consolidated && !ctx.supplier;
  if (!phoneNa && !PHONE.test(p.phone)) err(f("phone"), `${label}'s phone number must be in international form with no spaces, e.g. +60123456789`);
  if (p.phone.length > 20) err(f("phone"), `${label}'s phone number is longer than 20 characters`);
  for (const [k, value] of Object.entries({ name: p.name, tin: p.tin, idNumber: p.idNumber })) {
    if (!PRINTABLE.test(value)) err(f(k), `${label}'s ${k} contains a hidden or non-printable character`);
  }
  if (ctx.supplier) {
    if (!isCode("msic", p.msicCode)) err(f("msicCode"), `Supplier's MSIC code ${p.msicCode || "(blank)"} is not in LHDN's MSIC list`);
    if (!p.businessActivity.trim()) err(f("businessActivity"), "Supplier's business activity description is missing");
    if (p.businessActivity.length > 300) err(f("businessActivity"), "Supplier's business activity description is longer than 300 characters");
  }
  addressIssues(p.address, who, label, ctx.consolidated && !ctx.supplier, err);
}

function addressIssues(a: EinvoiceAddress, who: string, label: string, consolidatedBuyer: boolean, err: (field: string, message: string) => void) {
  const f = (k: string) => `${who}.address.${k}`;
  if (!a.line0.trim()) err(f("line0"), `${label}'s address line is missing`);
  for (const [k, line] of [["line0", a.line0], ["line1", a.line1], ["line2", a.line2]] as const) if (line.length > 150) err(f(k), `${label}'s address line is longer than 150 characters`);
  if (!isCode("countries", a.country)) err(f("country"), `${label}'s country ${a.country || "(blank)"} is not an LHDN country code (e.g. MYS)`);
  if (consolidatedBuyer) {
    if (a.state !== "17") err(f("state"), "A consolidated e-Invoice's buyer uses state code 17 (not applicable)");
    return;
  }
  if (!a.city.trim()) err(f("city"), `${label}'s city is missing`);
  if (a.city.length > 50) err(f("city"), `${label}'s city is longer than 50 characters`);
  if (a.country === "MYS") {
    if (!/^(0[1-9]|1[0-6])$/.test(a.state)) err(f("state"), `${label}'s state must be a Malaysian state code 01–16 (CV316, CV317)`);
    if (a.postcode.length > 5) err(f("postcode"), `${label}'s postcode may be at most 5 characters in Malaysia`);
  } else {
    if (!a.state.trim()) err(f("state"), `${label}'s state is missing (the state name, or 17 for not applicable)`);
    if (a.state.length > 50) err(f("state"), `${label}'s state is longer than 50 characters`);
    if (CODE_TABLES.states.has(a.state) && a.state !== "17") err(f("state"), "Malaysian state codes 01–16 are only for addresses in Malaysia (CV316)");
    if (a.postcode.length > 50) err(f("postcode"), `${label}'s postcode is longer than 50 characters`);
  }
}

const digits = (sen: number) => String(Math.abs(Math.trunc(sen))).length;

export const hasErrors = (issues: Issue[]) => issues.some((i) => i.level === "error");
export { GENERAL_TINS };
