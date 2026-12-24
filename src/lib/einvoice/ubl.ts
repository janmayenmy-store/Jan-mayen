/**
 * Writes an e-Invoice in the MyInvois UBL 2.1 JSON form, following the structure of the SDK's official
 * samples (sdk.myinvois.hasil.gov.my/sample/): every element is an array of objects, a value goes in "_",
 * and attributes sit beside it. Documents of every currency carry TaxCurrencyCode equal to the document
 * currency, so every amount has the same currencyID (SDK currency validator DC501, DC502, DC512).
 */
import { TYPE_CODES } from "./codes";
import { computeTotals, type EinvoiceAddress, type EinvoiceDocument, type EinvoiceLine, type EinvoiceParty } from "./model";

type Node = Record<string, unknown>;
const v = (value: unknown, attrs: Node = {}): Node[] => [{ _: value, ...attrs }];
const amt = (sen: number, currency: string): Node[] => [{ _: toDecimal(sen), currencyID: currency }];
const toDecimal = (sen: number) => Math.round(sen) / 100;
const taxScheme = [{ ID: v("OTH", { schemeID: "UN/ECE 5153", schemeAgencyID: "6" }) }];

export const UBL_NAMESPACES = {
  _D: "urn:oasis:names:specification:ubl:schema:xsd:Invoice-2",
  _A: "urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2",
  _B: "urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2",
};

export type IssueStamp = { date: string; time: string };

/** Issue date and time in UTC, as MyInvois requires ("the date must be the current date in the UTC timezone"). */
export function issueStamp(now = new Date()): IssueStamp {
  const iso = now.toISOString();
  return { date: iso.slice(0, 10), time: `${iso.slice(11, 19)}Z` };
}

function address(a: EinvoiceAddress): Node[] {
  const lines = [a.line0, a.line1, a.line2].filter((l, i) => i === 0 || l.trim() !== "");
  const out: Node = {
    CityName: v(a.city),
    ...(a.postcode ? { PostalZone: v(a.postcode) } : {}),
    CountrySubentityCode: v(a.state),
    AddressLine: lines.map((l) => ({ Line: v(l) })),
    Country: [{ IdentificationCode: v(a.country, { listID: "ISO3166-1", listAgencyID: "6" }) }],
  };
  return [out];
}

function identifications(p: EinvoiceParty): Node[] {
  return [
    { ID: v(p.tin, { schemeID: "TIN" }) },
    { ID: v(p.idNumber || "NA", { schemeID: p.idType }) },
    { ID: v(p.sstNo || "NA", { schemeID: "SST" }) },
    { ID: v(p.ttxNo || "NA", { schemeID: "TTX" }) },
  ];
}

function contact(p: EinvoiceParty): Node[] {
  return [{ Telephone: v(p.phone || "NA"), ...(p.email ? { ElectronicMail: v(p.email) } : {}) }];
}

function supplierParty(p: EinvoiceParty): Node[] {
  return [
    {
      Party: [
        {
          IndustryClassificationCode: v(p.msicCode, { name: p.businessActivity }),
          PartyIdentification: identifications(p),
          PostalAddress: address(p.address),
          PartyLegalEntity: [{ RegistrationName: v(p.name) }],
          Contact: contact(p),
        },
      ],
    },
  ];
}

function buyerParty(p: EinvoiceParty): Node[] {
  return [
    {
      Party: [
        {
          PostalAddress: address(p.address),
          PartyLegalEntity: [{ RegistrationName: v(p.name) }],
          PartyIdentification: identifications(p),
          Contact: contact(p),
        },
      ],
    },
  ];
}

function line(l: EinvoiceLine, i: number, currency: string): Node {
  const category: Node = { ID: v(l.taxType), ...(l.taxType === "E" ? { TaxExemptionReason: v(l.exemptionReason) } : {}), TaxScheme: taxScheme };
  const allowances: Node[] = [];
  if (l.discountSen) allowances.push({ ChargeIndicator: v(false), AllowanceChargeReason: v(l.discountReason || "Discount"), Amount: amt(l.discountSen, currency) });
  if (l.chargeSen) allowances.push({ ChargeIndicator: v(true), AllowanceChargeReason: v(l.chargeReason || "Charge"), Amount: amt(l.chargeSen, currency) });
  const classifications: Node[] = [
    ...(l.tariffCode ? [{ ItemClassificationCode: v(l.tariffCode, { listID: "PTC" }) }] : []),
    ...l.classifications.map((c) => ({ ItemClassificationCode: v(c, { listID: "CLASS" }) })),
  ];
  return {
    ID: v(String(i + 1)),
    InvoicedQuantity: v(l.quantity, { unitCode: l.unitCode }),
    LineExtensionAmount: amt(l.totalExcludingTaxSen, currency),
    ...(allowances.length ? { AllowanceCharge: allowances } : {}),
    TaxTotal: [
      {
        TaxAmount: amt(l.taxSen, currency),
        TaxSubtotal: [
          {
            TaxableAmount: amt(l.taxType === "E" ? l.exemptAmountSen || l.totalExcludingTaxSen : l.totalExcludingTaxSen, currency),
            TaxAmount: amt(l.taxSen, currency),
            Percent: v(l.taxRatePct ?? 0),
            TaxCategory: [category],
          },
        ],
      },
    ],
    Item: [
      {
        CommodityClassification: classifications,
        Description: v(l.description),
        ...(l.originCountry ? { OriginCountry: [{ IdentificationCode: v(l.originCountry) }] } : {}),
      },
    ],
    Price: [{ PriceAmount: v(Number(l.unitPrice), { currencyID: currency }) }],
    ItemPriceExtension: [{ Amount: amt(l.subtotalSen, currency) }],
  };
}

/** The UBL JSON object for one document. `extra` carries the signature elements of a version 1.1 document. */
export function toUbl(doc: EinvoiceDocument, stamp: IssueStamp, extra: { UBLExtensions?: unknown; Signature?: unknown } = {}) {
  const c = doc.currency;
  const t = computeTotals(doc);
  const billing: Node[] = [
    ...doc.references.map((r) => ({ InvoiceDocumentReference: [{ ID: v(r.codeNumber), UUID: v(r.uuid) }] })),
    ...(doc.billReference ? [{ AdditionalDocumentReference: [{ ID: v(doc.billReference) }] }] : []),
  ];
  const invoice: Node = {
    ...(extra.UBLExtensions ? { UBLExtensions: extra.UBLExtensions } : {}),
    ID: v(doc.codeNumber),
    IssueDate: v(stamp.date),
    IssueTime: v(stamp.time),
    InvoiceTypeCode: v(TYPE_CODES[doc.kind], { listVersionID: doc.version }),
    DocumentCurrencyCode: v(c),
    TaxCurrencyCode: v(c),
    ...(doc.billingPeriod
      ? { InvoicePeriod: [{ StartDate: v(doc.billingPeriod.start), EndDate: v(doc.billingPeriod.end), Description: v(doc.billingPeriod.frequency) }] }
      : {}),
    ...(billing.length ? { BillingReference: billing } : {}),
    ...(doc.customsImportRef ? { AdditionalDocumentReference: [{ ID: v(doc.customsImportRef), DocumentType: v("CustomsImportForm") }] } : {}),
    ...(extra.Signature ? { Signature: extra.Signature } : {}),
    AccountingSupplierParty: supplierParty(doc.supplier),
    AccountingCustomerParty: buyerParty(doc.buyer),
    ...(doc.paymentMode ? { PaymentMeans: [{ PaymentMeansCode: v(doc.paymentMode) }] } : {}),
    ...(doc.paymentTerms ? { PaymentTerms: [{ Note: v(doc.paymentTerms) }] } : {}),
    ...(c !== "MYR" ? { TaxExchangeRate: [{ SourceCurrencyCode: v(c), TargetCurrencyCode: v("MYR"), CalculationRate: v(doc.exchangeRate ?? 0) }] } : {}),
    TaxTotal: [
      {
        TaxAmount: amt(t.taxSen, c),
        TaxSubtotal: t.taxSubtotals.map((s) => ({
          TaxableAmount: amt(s.taxableSen, c),
          TaxAmount: amt(s.taxSen, c),
          TaxCategory: [{ ID: v(s.taxType), ...(s.taxType === "E" ? { TaxExemptionReason: v(s.exemptionReason) } : {}), TaxScheme: taxScheme }],
        })),
      },
    ],
    LegalMonetaryTotal: [
      {
        LineExtensionAmount: amt(t.netAmountSen, c),
        TaxExclusiveAmount: amt(t.excludingTaxSen, c),
        TaxInclusiveAmount: amt(t.includingTaxSen, c),
        ...(t.roundingSen ? { PayableRoundingAmount: amt(t.roundingSen, c) } : {}),
        PayableAmount: amt(t.payableSen, c),
      },
    ],
    InvoiceLine: doc.lines.map((l, i) => line(l, i, c)),
  };
  return { ...UBL_NAMESPACES, Invoice: [invoice] };
}

/** Minified JSON, as the SDK recommends for submission. */
export const serialiseUbl = (ubl: unknown) => JSON.stringify(ubl);
