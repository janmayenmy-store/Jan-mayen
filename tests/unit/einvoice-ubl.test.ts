import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { GENERAL_TIN } from "@/lib/einvoice/codes";
import { computeTotals, documentSchema, makeLine, partySchema, unitPriceOf, type EinvoiceDocument } from "@/lib/einvoice/model";
import { issueStamp, serialiseUbl, toUbl } from "@/lib/einvoice/ubl";
import { hasErrors, validateDocument } from "@/lib/einvoice/validate";

/** Official MyInvois SDK samples (sdk.myinvois.hasil.gov.my/sample/), version 1.0. */
const sample = (name: string) => JSON.parse(readFileSync(path.join(__dirname, "../fixtures/myinvois", name), "utf8"));

/** Every path of object keys in a UBL JSON tree, with array positions collapsed. */
function keyPaths(node: unknown, prefix = "", out = new Set<string>()): Set<string> {
  if (Array.isArray(node)) for (const n of node) keyPaths(n, prefix, out);
  else if (node && typeof node === "object") {
    for (const [k, v] of Object.entries(node)) {
      const p = prefix ? `${prefix}/${k}` : k;
      out.add(p);
      keyPaths(v, p, out);
    }
  }
  return out;
}

const supplier = partySchema.parse({
  name: "JAN MAYEN WORKS PLT",
  tin: "IG12345678901",
  idType: "BRN",
  idNumber: "202304000123",
  sstNo: "NA",
  email: "accounts@example.com",
  phone: "+60123456789",
  msicCode: "47711",
  businessActivity: "Retail sale of articles of clothing, articles of fur and clothing accessories",
  address: { line0: "Lot 66", line1: "Jalan Merdeka", postcode: "50480", city: "Kuala Lumpur", state: "14", country: "MYS" },
});

const consolidatedBuyer = partySchema.parse({
  name: "General Public",
  tin: GENERAL_TIN.generalPublic,
  idType: "BRN",
  idNumber: "NA",
  phone: "NA",
  address: { line0: "NA", state: "17", country: "MYS" },
});

function consolidated(): EinvoiceDocument {
  return documentSchema.parse({
    kind: "invoice",
    codeNumber: "CON-2026-11",
    billingPeriod: { start: "2026-11-01", end: "2026-11-30", frequency: "Monthly" },
    supplier,
    buyer: consolidatedBuyer,
    lines: [
      makeLine({ classifications: ["004"], description: "Receipt #1001", quantity: 1, subtotalSen: 15900, taxType: "06" }),
      makeLine({ classifications: ["004"], description: "Receipt #1002", quantity: 1, subtotalSen: 8950, taxType: "06" }),
    ],
  });
}

describe("UBL JSON writer", () => {
  it("writes only elements that appear in LHDN's official samples, with the same wrapping", () => {
    const official = new Set([
      ...keyPaths(sample("1.0-Invoice-Sample.json")),
      ...keyPaths(sample("1.0-Invoice-Consolidated-Sample.json")),
      ...keyPaths(sample("1.0-Credit-Note-Sample.json")),
      ...keyPaths(sample("1.0-Invoice-ForeignCurrency-Sample.json")),
    ]);
    const credit = documentSchema.parse({
      ...consolidated(),
      kind: "refund_note",
      codeNumber: "RN-1001-1",
      buyer: partySchema.parse({ ...supplier, name: "Example Buyer Sdn Bhd", tin: "C2584563200", idNumber: "201901234567", msicCode: "", businessActivity: "" }),
      references: [{ uuid: "F9D425P6DS7D8IU", codeNumber: "INV-1001" }],
      billReference: "#1001",
      currency: "USD",
      exchangeRate: 4.72,
      lines: [makeLine({ classifications: ["022"], description: "Linen shirt — M / Sand", quantity: 2, subtotalSen: 31800, discountSen: 3180, taxType: "01", taxRatePct: 10, taxSen: 2862 })],
    });
    for (const doc of [consolidated(), credit]) {
      const ours = keyPaths(toUbl(doc, issueStamp(new Date("2026-12-03T02:15:00Z"))));
      const invented = [...ours].filter((p) => !official.has(p));
      expect(invented).toEqual([]);
    }
  });

  it("follows the consolidated sample: buyer EI00000000010, classification 004, one line per receipt", () => {
    const ubl = toUbl(consolidated(), issueStamp(new Date("2026-12-03T02:15:00Z")));
    const inv = ubl.Invoice[0] as Record<string, any>;
    expect(ubl._D).toBe("urn:oasis:names:specification:ubl:schema:xsd:Invoice-2");
    expect(inv.IssueDate).toEqual([{ _: "2026-12-03" }]);
    expect(inv.IssueTime).toEqual([{ _: "02:15:00Z" }]);
    expect(inv.InvoiceTypeCode).toEqual([{ _: "01", listVersionID: "1.0" }]);
    const ids = inv.AccountingCustomerParty[0].Party[0].PartyIdentification.map((x: any) => [x.ID[0].schemeID, x.ID[0]._]);
    expect(ids).toEqual([["TIN", "EI00000000010"], ["BRN", "NA"], ["SST", "NA"], ["TTX", "NA"]]);
    expect(inv.InvoiceLine.map((l: any) => l.Item[0].CommodityClassification[0].ItemClassificationCode[0])).toEqual([
      { _: "004", listID: "CLASS" },
      { _: "004", listID: "CLASS" },
    ]);
    expect(inv.LegalMonetaryTotal[0].PayableAmount).toEqual([{ _: 248.5, currencyID: "MYR" }]);
    expect(inv.TaxTotal[0].TaxSubtotal[0].TaxCategory[0].ID).toEqual([{ _: "06" }]);
    // Minified, with plain decimals (no scientific notation).
    expect(serialiseUbl(ubl)).not.toMatch(/\s{2}|\de[+-]?\d/);
  });

  it("writes a note's reference to the original e-Invoice and a foreign currency's exchange rate", () => {
    const doc = documentSchema.parse({
      ...consolidated(),
      kind: "self_billed_credit_note",
      currency: "USD",
      exchangeRate: 4.4,
      references: [{ uuid: "ABC123", codeNumber: "SB-0001" }],
    });
    const inv = toUbl(doc, issueStamp())!.Invoice[0] as Record<string, any>;
    expect(inv.InvoiceTypeCode[0]._).toBe("12");
    expect(inv.BillingReference[0]).toEqual({ InvoiceDocumentReference: [{ ID: [{ _: "SB-0001" }], UUID: [{ _: "ABC123" }] }] });
    expect(inv.TaxExchangeRate).toEqual([{ SourceCurrencyCode: [{ _: "USD" }], TargetCurrencyCode: [{ _: "MYR" }], CalculationRate: [{ _: 4.4 }] }]);
    expect(inv.TaxCurrencyCode).toEqual([{ _: "USD" }]);
    expect(inv.LegalMonetaryTotal[0].PayableAmount[0].currencyID).toBe("USD");
  });
});

describe("totals", () => {
  it("follows the SDK's mathematical mappings", () => {
    const doc = documentSchema.parse({
      ...consolidated(),
      lines: [
        makeLine({ classifications: ["022"], description: "A", quantity: 3, subtotalSen: 10000, discountSen: 1000, taxType: "01", taxRatePct: 10, taxSen: 900 }),
        makeLine({ classifications: ["022"], description: "B", quantity: 1, subtotalSen: 5000, taxType: "06" }),
        makeLine({ classifications: ["022"], description: "C", quantity: 1, subtotalSen: 2000, taxType: "01", taxRatePct: 10, taxSen: 200 }),
      ],
    });
    const t = computeTotals(doc);
    expect(t.netAmountSen).toBe(9000 + 5000 + 2000);
    expect(t.taxSen).toBe(1100);
    expect(t.includingTaxSen).toBe(17100);
    expect(t.taxSubtotals).toEqual([
      { taxType: "01", taxableSen: 11000, taxSen: 1100, exemptionReason: "" },
      { taxType: "06", taxableSen: 5000, taxSen: 0, exemptionReason: "" },
    ]);
  });

  it("gives a unit price that reconciles with the subtotal", () => {
    expect(unitPriceOf(10000, 3)).toBe("33.333");
    expect(unitPriceOf(15900, 1)).toBe("159.00");
    expect(unitPriceOf(4500, 4)).toBe("11.25");
    expect(Math.round(Number(unitPriceOf(10001, 7)) * 7 * 100)).toBe(10001);
  });
});

describe("validation before submission", () => {
  it("accepts a complete consolidated e-Invoice", () => {
    const issues = validateDocument(consolidated());
    expect(issues.filter((i) => i.level === "error")).toEqual([]);
  });

  it("reports missing supplier details, wrong state codes and general-TIN misuse", () => {
    const doc = documentSchema.parse({
      ...consolidated(),
      supplier: { ...supplier, tin: "", msicCode: "", address: { ...supplier.address, state: "17" } },
      buyer: { ...consolidatedBuyer, address: { ...consolidatedBuyer.address, state: "14" } },
    });
    const fields = validateDocument(doc).filter((i) => i.level === "error").map((i) => i.field);
    expect(fields).toEqual(expect.arrayContaining(["supplier.tin", "supplier.msicCode", "supplier.address.state", "buyer.address.state"]));

    const individual = documentSchema.parse({
      ...consolidated(),
      lines: [makeLine({ classifications: ["022"], description: "Shirt", quantity: 1, subtotalSen: 100, taxType: "06" })],
    });
    expect(validateDocument(individual).map((i) => i.message).join(" ")).toMatch(/ERR236/);

    const foreignSupplierOnNormal = documentSchema.parse({ ...consolidated(), supplier: { ...supplier, tin: GENERAL_TIN.foreignSupplier } });
    expect(validateDocument(foreignSupplierOnNormal).map((i) => i.message).join(" ")).toMatch(/ERR220/);
  });

  it("requires notes to name the original e-Invoice, and rejects negative or inconsistent lines", () => {
    const note = documentSchema.parse({ ...consolidated(), kind: "refund_note" });
    expect(hasErrors(validateDocument(note))).toBe(true);
    const bad = consolidated();
    bad.lines[0] = { ...bad.lines[0], totalExcludingTaxSen: bad.lines[0].totalExcludingTaxSen + 1 };
    bad.lines[1] = { ...bad.lines[1], subtotalSen: -100, totalExcludingTaxSen: -100, unitPrice: "-1.00" };
    const msgs = validateDocument(bad).map((i) => i.message);
    expect(msgs).toEqual(expect.arrayContaining(["Subtotal − discount + charge does not equal the total excluding tax"]));
    expect(msgs.some((m) => /cannot be negative/.test(m))).toBe(true);
  });

  it("checks phone numbers, unit codes and the foreign-currency exchange rate", () => {
    const doc = documentSchema.parse({ ...consolidated(), currency: "USD", supplier: { ...supplier, phone: "012-345 678" } });
    doc.lines[0] = { ...doc.lines[0], unitCode: "BOX1" };
    const fields = validateDocument(doc).filter((i) => i.level === "error").map((i) => i.field);
    expect(fields).toEqual(expect.arrayContaining(["exchangeRate", "supplier.phone", "lines[1]"]));
  });
});
