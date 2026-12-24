/**
 * LHDN e-Invoices prepared from the ERP's records (Phase 4 P4b).
 *
 * Scripted Shopify orders go through the real sync and posting code:
 *   #5001  Oct 2026  kebaya RM 110 + RM 8 shipping, no e-Invoice requested → consolidated
 *   #5002  Oct 2026  kebaya RM 110, returned and refunded in Nov → consolidated, then consolidated refund note
 *   #5003  Nov 2026  kebaya RM 110 + RM 10 shipping, buyer gives a TIN → individual invoice; RM 10 shipping refunded
 *                    → refund note referring to it
 * and a foreign service provider's USD invoice → self-billed invoice (classification 035).
 *
 * The amounts on every document are those the ledger holds; nothing is estimated.
 */
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeDb, db, schema } from "@/lib/db";
import { setShopifyClientOverride } from "@/lib/integrations/shopify/client";
import { syncCustomers, syncOrders, syncProducts } from "@/lib/integrations/shopify/sync";
import type { SLineItem, SOrder, STransaction } from "@/lib/integrations/shopify/types";
import { GENERAL_TIN } from "@/lib/einvoice/codes";
import { documentSchema, type EinvoiceDocument } from "@/lib/einvoice/model";
import { saveSettings } from "@/lib/settings";
import {
  discardDraft,
  editDraft,
  einvoicesForOrder,
  einvoiceWorklist,
  getEinvoice,
  prepareAgain,
  prepareConsolidatedInvoice,
  prepareConsolidatedRefundNote,
  prepareOrderInvoice,
  prepareRefundNote,
  prepareSelfBilledInvoice,
  previewUbl,
  saveCustomerEinvoiceDetails,
} from "@/lib/services/einvoices";
import { createSupplierInvoice, postSupplierInvoice } from "@/lib/services/purchasing";
import { createSupplier } from "@/lib/services/suppliers";
import { FakeShopifyClient, LOCATION_ID, ORDER_1002, PRODUCT, SHOP, VARIANTS, CUSTOMER, page } from "../fixtures/shopify";
import { resetDatabase } from "../helpers/db";

const m = (amount: string) => ({ shopMoney: { amount } });
const gid = (type: string, n: number) => `gid://shopify/${type}/50${String(n).padStart(11, "0")}`;
const kebaya = (id: string, currentQuantity = 1): SLineItem => ({
  ...ORDER_1002.lineItems.nodes[0],
  id,
  quantity: 1,
  currentQuantity,
  originalUnitPriceSet: m("110.0"),
  discountedUnitPriceAfterAllDiscountsSet: m("110.0"),
});
const txn = (n: number, kind: string, amount: string, at: string): STransaction => ({ id: gid("OrderTransaction", n), kind, status: "SUCCESS", gateway: "Bank Deposit", processedAt: at, amountSet: m(amount), fees: [] });
const lines = (...nodes: SLineItem[]) => ({ pageInfo: { hasNextPage: false, endCursor: null }, nodes });
const shipping = (amount: string) => ({ nodes: [{ title: "Standard", code: "STD", originalPriceSet: m(amount), discountedPriceSet: m(amount) }] });

function order(n: number, at: string, o: Partial<SOrder>): SOrder {
  return {
    ...ORDER_1002,
    id: gid("Order", n),
    name: `#${n}`,
    createdAt: at,
    processedAt: at,
    updatedAt: at,
    taxesIncluded: false,
    displayFinancialStatus: "PAID",
    displayFulfillmentStatus: "UNFULFILLED",
    returnStatus: "NO_RETURN",
    discountCodes: [],
    totalDiscountsSet: m("0.0"),
    totalTaxSet: m("0.0"),
    totalShippingPriceSet: m("0.0"),
    totalRefundedSet: m("0.0"),
    shippingLines: { nodes: [] },
    refunds: [],
    returns: { nodes: [] },
    fulfillments: [],
    customerJourneySummary: null,
    ...o,
  } as SOrder;
}

const ORDERS: SOrder[] = [
  order(5001, "2026-10-05T02:00:00Z", {
    subtotalPriceSet: m("110.0"),
    totalPriceSet: m("118.0"),
    currentTotalPriceSet: m("118.0"),
    totalShippingPriceSet: m("8.0"),
    shippingLines: shipping("8.0"),
    lineItems: lines(kebaya(gid("LineItem", 11))),
    transactions: [txn(1, "SALE", "118.0", "2026-10-05T03:00:00Z")],
  }),
  order(5002, "2026-10-20T02:00:00Z", {
    updatedAt: "2026-11-03T02:00:00Z",
    displayFinancialStatus: "REFUNDED",
    returnStatus: "RETURNED",
    subtotalPriceSet: m("110.0"),
    totalPriceSet: m("110.0"),
    totalRefundedSet: m("110.0"),
    currentTotalPriceSet: m("0.0"),
    lineItems: lines(kebaya(gid("LineItem", 21), 0)),
    refunds: [
      {
        id: gid("Refund", 21),
        createdAt: "2026-11-03T02:00:00Z",
        note: "Returned",
        totalRefundedSet: m("110.0"),
        refundLineItems: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [{ lineItem: { id: gid("LineItem", 21) }, quantity: 1, restockType: "RETURN", location: { id: LOCATION_ID }, subtotalSet: m("110.0"), totalTaxSet: m("0.0") }] },
        refundShippingLines: { nodes: [] },
      },
    ],
    transactions: [txn(2, "SALE", "110.0", "2026-10-20T03:00:00Z"), txn(3, "REFUND", "110.0", "2026-11-03T02:00:00Z")],
  }),
  order(5003, "2026-11-10T02:00:00Z", {
    updatedAt: "2026-11-12T02:00:00Z",
    displayFinancialStatus: "PARTIALLY_REFUNDED",
    subtotalPriceSet: m("110.0"),
    totalPriceSet: m("120.0"),
    totalRefundedSet: m("10.0"),
    currentTotalPriceSet: m("110.0"),
    totalShippingPriceSet: m("10.0"),
    shippingLines: shipping("10.0"),
    lineItems: lines(kebaya(gid("LineItem", 31))),
    refunds: [
      {
        id: gid("Refund", 31),
        createdAt: "2026-11-12T02:00:00Z",
        note: "Late delivery: shipping refunded",
        totalRefundedSet: m("10.0"),
        refundLineItems: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
        refundShippingLines: { nodes: [{ subtotalAmountSet: m("10.0"), taxAmountSet: m("0.0") }] },
      },
    ],
    transactions: [txn(4, "SALE", "120.0", "2026-11-10T03:00:00Z"), txn(5, "REFUND", "10.0", "2026-11-12T02:00:00Z")],
  }),
];

const fake = new FakeShopifyClient({
  ShopInfo: () => SHOP,
  Products: () => ({ products: page([PRODUCT]) }),
  ProductById: () => ({ product: PRODUCT }),
  Variants: () => ({ productVariants: page(VARIANTS) }),
  Customers: () => ({ customers: page([CUSTOMER]) }),
  CustomerById: () => ({ customer: CUSTOMER }),
  Orders: () => ({ orders: page(ORDERS) }),
});

let userId: string;
const byNumber = async (n: string) => (await db().select().from(schema.orders).where(eq(schema.orders.orderNumber, n)))[0];
const payload = async (id: string) => documentSchema.parse((await getEinvoice(id))!.row.payload) as EinvoiceDocument;
const errorsOf = async (id: string) => ((await getEinvoice(id))!.issues ?? []).filter((i) => i.level === "error").map((i) => i.message);
/** What MyInvois would report on a valid document; the real client arrives with submission (P4d). */
/** The database's own message for a statement a trigger refused. */
async function dbError(p: Promise<unknown>) {
  try {
    await p;
    return "no error";
  } catch (e) {
    const err = e as { message?: string; cause?: { message?: string } };
    return err.cause?.message ?? err.message ?? String(e);
  }
}
const markValid = (id: string, uuid: string) =>
  db().update(schema.einvoiceDocuments).set({ status: "valid", environment: "sandbox", externalUuid: uuid, longId: `LONG${uuid}`, submittedDocument: "{}", documentHash: "x", validatedAt: new Date() }).where(eq(schema.einvoiceDocuments.id, id));

beforeAll(async () => {
  await resetDatabase();
  setShopifyClientOverride(fake);
  await syncProducts({ trigger: "manual" });
  await syncCustomers({ trigger: "manual" });
  await syncOrders({ trigger: "manual" });
  [{ id: userId }] = await db().insert(schema.users).values({ email: "einv-acc@example.com", name: "Accountant", role: "accountant", passwordHash: "x" }).returning();
});
afterAll(async () => {
  setShopifyClientOverride(null);
  await closeDb();
});

describe("company details", () => {
  it("keeps a document a draft, naming what is missing, until the company details are complete", async () => {
    const doc = await prepareConsolidatedInvoice(userId, 2026, 10);
    expect(doc.status).toBe("draft");
    const errors = await errorsOf(doc.id);
    expect(errors.some((e) => /TIN/.test(e))).toBe(true);
    expect(errors.some((e) => /MSIC/.test(e))).toBe(true);

    await saveSettings("company", { legalName: "JAN MAYEN WORKS PLT", brandName: "JAN MAYEN", registrationNo: "202404001234", tin: "PL12345678090", sstNo: "", msicCode: "47711", businessActivity: "", address: "1 Jalan Contoh", email: "accounts@janmayen.test", phone: "03-1234 5678", baseCurrency: "MYR" }, userId);
    await saveSettings("einvoice", { address: { line0: "1 Jalan Contoh", line1: "", line2: "", postcode: "63000", city: "Cyberjaya", state: "Selangor", country: "MYS" } }, userId);
    const again = await prepareAgain(userId, doc.id);
    expect(again.id).toBe(doc.id);
    expect(await errorsOf(doc.id)).toEqual([]);
    expect(again.status).toBe("ready");
    const p = await payload(doc.id);
    expect(p.supplier).toMatchObject({ tin: "PL12345678090", idType: "BRN", idNumber: "202404001234", msicCode: "47711", businessActivity: "Retail sale of articles of clothing, articles of fur and clothing accessories", phone: "+60312345678" });
    expect(p.supplier.address).toMatchObject({ state: "10", country: "MYS", postcode: "63000" });
  });
});

describe("consolidated e-Invoice for Shopify sales", () => {
  it("lists each October order at the amount the ledger holds, to the general public", async () => {
    const [d] = await db().select().from(schema.einvoiceDocuments).where(eq(schema.einvoiceDocuments.codeNumber, "CON-202610"));
    expect(d).toMatchObject({ documentType: "invoice", isConsolidated: true, status: "ready", totalPayable: "228.00", periodStart: "2026-10-01", periodEnd: "2026-10-31" });
    const p = await payload(d.id);
    expect(p.buyer).toMatchObject({ name: "General Public", tin: GENERAL_TIN.generalPublic, idNumber: "NA", address: { state: "17", country: "MYS" } });
    expect(p.lines.map((l) => [l.description, l.classifications, l.totalExcludingTaxSen, l.taxType])).toEqual([
      ["Receipt #5001", ["004"], 11800, "06"],
      ["Receipt #5002", ["004"], 11000, "06"],
    ]);
    expect(p.billingPeriod).toEqual({ start: "2026-10-01", end: "2026-10-31", frequency: "Monthly" });
  });

  it("previews the UBL JSON MyInvois accepts, without storing it", async () => {
    const [d] = await db().select().from(schema.einvoiceDocuments).where(eq(schema.einvoiceDocuments.codeNumber, "CON-202610"));
    const ubl = JSON.parse(previewUbl((await getEinvoice(d.id))!));
    const inv = ubl.Invoice[0];
    expect(inv.ID[0]._).toBe("CON-202610");
    expect(inv.InvoiceTypeCode[0]).toMatchObject({ _: "01", listVersionID: "1.0" });
    expect(inv.LegalMonetaryTotal[0].PayableAmount[0]).toMatchObject({ _: 228, currencyID: "MYR" });
    expect(inv.AccountingCustomerParty[0].Party[0].PartyIdentification[0].ID[0]).toMatchObject({ _: GENERAL_TIN.generalPublic, schemeID: "TIN" });
    expect((await getEinvoice(d.id))!.row.submittedDocument).toBeNull();
  });

  it("refuses a month that has not ended, and a month with no orders", async () => {
    await expect(prepareConsolidatedInvoice(userId, 2026, 12)).rejects.toThrow(/once the month has ended/);
    await expect(prepareConsolidatedInvoice(userId, 2026, 9)).rejects.toThrow(/No orders/);
  });
});

describe("individual e-Invoice for a buyer who asks for one", () => {
  it("needs the buyer's TIN", async () => {
    const o = await byNumber("#5003");
    await expect(prepareOrderInvoice(userId, o.id)).rejects.toThrow(/no TIN/);
  });

  it("stores the buyer's details encrypted and uses them on the e-Invoice", async () => {
    const o = await byNumber("#5003");
    await saveCustomerEinvoiceDetails(userId, o.customerId!, "IG12345678090", {
      name: "Test Customer",
      idType: "NRIC",
      idNumber: "900101145678",
      sstNo: "",
      email: "",
      phone: "012-345 6789",
      msicCode: "",
      businessActivity: "",
      address: { line0: "12 Jalan Contoh", line1: "", line2: "", postcode: "", city: "", state: "", country: "" },
    });
    const [raw] = (await db().execute(sql`SELECT einvoice_profile::text AS p FROM customers WHERE id = ${o.customerId}`)).rows as { p: string }[];
    expect(raw.p).toContain("encrypted");
    expect(raw.p).not.toContain("900101145678");

    const doc = await prepareOrderInvoice(userId, o.id);
    expect(doc).toMatchObject({ codeNumber: "INV-5003", status: "ready", totalPayable: "120.00" });
    const p = await payload(doc.id);
    // Blank fields fall back to the Shopify record: postcode, city and state (Kuala Lumpur → 14).
    expect(p.buyer).toMatchObject({ name: "Test Customer", tin: "IG12345678090", idType: "NRIC", idNumber: "900101145678", phone: "+60123456789", email: "customer@example.com" });
    expect(p.buyer.address).toMatchObject({ line0: "12 Jalan Contoh", postcode: "62250", city: "Kuala Lumpur", state: "14", country: "MYS" });
    expect(p.lines.map((l) => [l.description, l.classifications[0], l.totalExcludingTaxSen])).toEqual([
      ["Embroidered Nyonya Kebaya Top - Sage Green — Sage Green / XS", "022", 11000],
      ["Shipping", "022", 1000],
    ]);
    expect(p.billReference).toBe("#5003");
  });

  it("leaves the order out of November's consolidated e-Invoice", async () => {
    await expect(prepareConsolidatedInvoice(userId, 2026, 11)).rejects.toThrow(/No orders/);
    const o = await byNumber("#5003");
    const e = await einvoicesForOrder(o.id, o.processedAt);
    expect(e.individual.map((d) => d.codeNumber)).toEqual(["INV-5003"]);
  });

  it("lets staff fill in what the ERP cannot know, and checks again", async () => {
    const [d] = await db().select().from(schema.einvoiceDocuments).where(eq(schema.einvoiceDocuments.codeNumber, "INV-5003"));
    const saved = await editDraft(userId, d.id, { lines: [{ index: 0, classification: "008" }, { index: 1, taxType: "07" }] });
    expect(saved.status).toBe("draft");
    expect(await errorsOf(d.id)).toEqual(["Tax type 07 is not in LHDN's list"]);
    const fixed = await editDraft(userId, d.id, { lines: [{ index: 1, taxType: "06" }] });
    expect(fixed.status).toBe("ready");
    expect((await payload(d.id)).lines.map((l) => l.classifications[0])).toEqual(["008", "022"]);
  });

  it("refuses an individual e-Invoice for an order already in a submitted consolidated e-Invoice", async () => {
    const [cons] = await db().select().from(schema.einvoiceDocuments).where(eq(schema.einvoiceDocuments.codeNumber, "CON-202610"));
    await markValid(cons.id, "CONS10UUID");
    const o = await byNumber("#5001");
    await expect(prepareOrderInvoice(userId, o.id)).rejects.toThrow(/already in MyInvois/);
  });
});

describe("refund notes", () => {
  it("notes a refund on an order with its own e-Invoice once that e-Invoice is valid", async () => {
    const o = await byNumber("#5003");
    const [r] = await db().select().from(schema.orderRefunds).where(eq(schema.orderRefunds.orderId, o.id));
    const draft = await prepareRefundNote(userId, r.id);
    expect(draft).toMatchObject({ codeNumber: "RN-5003-1", status: "draft", totalPayable: "10.00" });
    expect((await errorsOf(draft.id)).some((e) => /must be valid in MyInvois first/.test(e))).toBe(true);

    const [inv] = await db().select().from(schema.einvoiceDocuments).where(eq(schema.einvoiceDocuments.codeNumber, "INV-5003"));
    await markValid(inv.id, "INV5003UUID");
    const note = await prepareAgain(userId, draft.id);
    expect(note.status).toBe("ready");
    const p = await payload(note.id);
    expect(p.kind).toBe("refund_note");
    expect(p.references).toEqual([{ uuid: "INV5003UUID", codeNumber: "INV-5003" }]);
    expect(p.buyer.tin).toBe("IG12345678090");
    expect(p.lines.map((l) => [l.description, l.totalExcludingTaxSen])).toEqual([["Shipping refunded", 1000]]);
    expect(note.originalDocumentId).toBe(inv.id);
  });

  it("can issue a credit note instead, replacing the refund note draft", async () => {
    const o = await byNumber("#5003");
    const [r] = await db().select().from(schema.orderRefunds).where(eq(schema.orderRefunds.orderId, o.id));
    const cn = await prepareRefundNote(userId, r.id, "credit_note");
    expect(cn).toMatchObject({ codeNumber: "CN-5003-1", documentType: "credit_note", status: "ready" });
    const rows = await db().select().from(schema.einvoiceDocuments).where(eq(schema.einvoiceDocuments.sourceId, r.id));
    expect(rows.map((d) => d.documentType)).toEqual(["credit_note"]);
  });

  it("puts refunds of consolidated orders in the month's consolidated refund note, referring to the month sold", async () => {
    const doc = await prepareConsolidatedRefundNote(userId, 2026, 11);
    expect(doc).toMatchObject({ codeNumber: "CRN-202611", documentType: "refund_note", isConsolidated: true, status: "ready", totalPayable: "110.00" });
    const p = await payload(doc.id);
    expect(p.references).toEqual([{ uuid: "CONS10UUID", codeNumber: "CON-202610" }]);
    expect(p.lines.map((l) => [l.description, l.totalExcludingTaxSen])).toEqual([["Refund for receipt #5002", 11000]]);
    const notes = (await getEinvoice(doc.id))!.issues.filter((i) => i.level === "warning").map((i) => i.message);
    expect(notes.some((n) => /tax agent/.test(n))).toBe(true);
  });
});

describe("self-billed e-Invoice", () => {
  it("is issued by JAN MAYEN for a foreign service provider's invoice", async () => {
    const s = await createSupplier(userId, {
      code: "ADS1",
      name: "Example Ads Inc.",
      phone: "+1 650 555 0100",
      country: "US",
      currency: "USD",
      selfBilledClassification: "035",
      einvoiceProfile: { idType: "BRN", address: { line0: "1 Example Way", city: "Menlo Park", state: "CA" } },
    });
    const [raw] = (await db().execute(sql`SELECT einvoice_profile::text AS p, self_billed_classification AS c FROM suppliers WHERE id = ${s.id}`)).rows as { p: string; c: string }[];
    expect(raw.c).toBe("035");
    expect(raw.p).toContain("encrypted");

    const inv = await createSupplierInvoice(userId, { supplierId: s.id, supplierInvoiceNo: "ADS-NOV-26", invoiceDate: "2026-11-30", currency: "USD", exchangeRate: 4.5, lines: [{ description: "Advertising, November", accountCode: "6615", quantity: 1, unitPrice: 200 }] });
    await expect(prepareSelfBilledInvoice(userId, inv.id)).rejects.toThrow(/posted/);
    await postSupplierInvoice(inv.id, userId);
    const doc = await prepareSelfBilledInvoice(userId, inv.id);
    const p = await payload(doc.id);
    expect(await errorsOf(doc.id)).toEqual([]);
    expect(doc.status).toBe("ready");
    expect(doc.codeNumber).toMatch(/^SB-/);
    expect(p).toMatchObject({ kind: "self_billed_invoice", currency: "USD", exchangeRate: 4.5, billReference: "ADS-NOV-26" });
    expect(p.supplier).toMatchObject({ name: "Example Ads Inc.", tin: GENERAL_TIN.foreignSupplier, idNumber: "NA", msicCode: "00000", phone: "+16505550100", address: { country: "USA", state: "CA" } });
    expect(p.buyer.tin).toBe("PL12345678090");
    expect(p.lines.map((l) => [l.classifications[0], l.totalExcludingTaxSen, l.taxType])).toEqual([["035", 20000, "06"]]);
    const ubl = JSON.parse(previewUbl((await getEinvoice(doc.id))!)).Invoice[0];
    expect(ubl.InvoiceTypeCode[0]._).toBe("11");
    expect(ubl.TaxExchangeRate[0]).toMatchObject({ SourceCurrencyCode: [{ _: "USD" }], TargetCurrencyCode: [{ _: "MYR" }], CalculationRate: [{ _: 4.5 }] });

    const work = await einvoiceWorklist();
    expect(work.selfBilled).toEqual([]);
  });
});

describe("once MyInvois has a document", () => {
  it("it cannot be changed, prepared again, discarded or deleted", async () => {
    const [d] = await db().select().from(schema.einvoiceDocuments).where(eq(schema.einvoiceDocuments.codeNumber, "CON-202610"));
    await expect(prepareAgain(userId, d.id)).rejects.toThrow(/already in MyInvois/);
    await expect(editDraft(userId, d.id, { paymentMode: "03" })).rejects.toThrow(/only a draft/);
    await expect(discardDraft(userId, d.id)).rejects.toThrow(/never submitted/);
    expect(await dbError(db().update(schema.einvoiceDocuments).set({ payload: { changed: true } }).where(eq(schema.einvoiceDocuments.id, d.id)))).toMatch(/content cannot change/);
    expect(await dbError(db().update(schema.einvoiceDocuments).set({ status: "invalid" }).where(eq(schema.einvoiceDocuments.id, d.id)))).toMatch(/cannot move from valid to invalid/);
    expect(await dbError(db().delete(schema.einvoiceDocuments).where(eq(schema.einvoiceDocuments.id, d.id)))).toMatch(/cannot be deleted/);
  });

  it("a production document cannot return to draft; a sandbox test can", async () => {
    const [d] = await db().select().from(schema.einvoiceDocuments).where(eq(schema.einvoiceDocuments.codeNumber, "CON-202610"));
    await db().update(schema.einvoiceDocuments).set({ status: "cancelled", cancelledAt: new Date(), statusReason: "Test" }).where(eq(schema.einvoiceDocuments.id, d.id));
    await db().execute(sql`UPDATE einvoice_documents SET status = 'draft', submitted_document = NULL WHERE id = ${d.id}`);
    expect((await getEinvoice(d.id))!.row.status).toBe("draft");

    const [inv] = await db().select().from(schema.einvoiceDocuments).where(eq(schema.einvoiceDocuments.codeNumber, "INV-5003"));
    await db().execute(sql`ALTER TABLE einvoice_documents DISABLE TRIGGER jm_guard_einvoice`);
    await db().update(schema.einvoiceDocuments).set({ environment: "production" }).where(eq(schema.einvoiceDocuments.id, inv.id));
    await db().execute(sql`ALTER TABLE einvoice_documents ENABLE TRIGGER jm_guard_einvoice`);
    expect(await dbError(db().update(schema.einvoiceDocuments).set({ status: "draft" }).where(eq(schema.einvoiceDocuments.id, inv.id)))).toMatch(/cannot return to draft/);
  });
});
