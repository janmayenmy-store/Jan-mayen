/**
 * Withholding tax on supplier invoices (Phase 4 P4c).
 *
 *   SG-100  USD 1,000 at 4.5 from a Singapore consultant: section 109B 10% on RM 4,500 = RM 450 (CP37D)
 *   CN-200  RM 5,000 from a non-resident contractor, RM 2,000 of it for services in Malaysia:
 *           section 107A 10% = RM 200 and 3% = RM 60 (CP37A)
 *
 * Checks the ledger (2000 and 2390), the payables subledger and ageing, the revaluation of the USD balance, the
 * remittance to LHDN, and what cannot be changed once posted or remitted.
 */
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeDb, db, schema } from "@/lib/db";
import { createManualJournal } from "@/lib/services/accounting";
import { previewRevaluation, saveRate } from "@/lib/services/fx";
import { accountBalances } from "@/lib/services/ledger";
import { payablesAgeing } from "@/lib/services/payables-reports";
import { createSupplierInvoice, createSupplierPayment, postSupplierInvoice, voidSupplierInvoice, voidSupplierPayment } from "@/lib/services/purchasing";
import { updateSupplier } from "@/lib/services/suppliers";
import { reconcilePayables } from "@/lib/services/reconciliation";
import {
  invoiceWithholdings,
  oneMonthAfter,
  recordRemittance,
  saveWithholdingCode,
  setInvoiceWithholdings,
  voidRemittance,
  WHT_PRESETS,
  withholdingOutstanding,
  withholdingScheduleDoc,
  withholdingSummary,
} from "@/lib/services/withholding-tax";
import { resetDatabase } from "../helpers/db";

let userId: string;
let bankAccountId: string;
let sgId: string;
let cnId: string;
const codes: Record<string, string> = {};
const bal = async (code: string) => ((await accountBalances(db(), { to: "2099-12-31", codes: [code] }))[0]?.netSen ?? 0) / 100;
const invoice = async (id: string) => (await db().select().from(schema.supplierInvoices).where(eq(schema.supplierInvoices.id, id)))[0];
async function dbError(p: Promise<unknown>) {
  try {
    await p;
    return "no error";
  } catch (e) {
    const err = e as { message?: string; cause?: { message?: string } };
    return err.cause?.message ?? err.message ?? String(e);
  }
}

beforeAll(async () => {
  await resetDatabase();
  [{ id: userId }] = await db().insert(schema.users).values({ email: "wht-fm@example.com", name: "Finance", role: "finance_manager", passwordHash: "x" }).returning();
  [{ id: bankAccountId }] = await db().select().from(schema.bankAccounts).limit(1);
  [{ id: sgId }] = await db().insert(schema.suppliers).values({ code: "SG1", name: "Example Consulting Pte Ltd", country: "SG", currency: "USD", paymentTermsDays: 30 }).returning();
  [{ id: cnId }] = await db().insert(schema.suppliers).values({ code: "CN1", name: "Example Shopfitters Ltd", country: "CN", paymentTermsDays: 30 }).returning();
  await createManualJournal(userId, { date: "2026-10-01", description: "Partners' capital", lines: [{ accountCode: "1010", debit: 50000 }, { accountCode: "3000", credit: 50000 }] });
});
afterAll(closeDb);

describe("codes", () => {
  it("saves a code only with its section, form and source, recording who confirmed it", async () => {
    await expect(saveWithholdingCode(userId, null, { code: "109B", label: "Services", section: "Section 109B", ratePct: 10, base: "gross", form: "CP37D", source: "" })).rejects.toThrow(/where the rate comes from/);
    for (const p of WHT_PRESETS) {
      const row = await saveWithholdingCode(userId, null, p);
      codes[row.code] = row.id;
      expect(row).toMatchObject({ confirmedBy: userId, active: true });
    }
    expect(Object.keys(codes).sort()).toEqual(["107A-10", "107A-3", "109-INT", "109-ROY", "109B"]);
    await expect(saveWithholdingCode(userId, null, WHT_PRESETS[0])).rejects.toThrow(/already exists/);
  });

  it("keeps a supplier's usual code, clears it on a blank choice, and refuses anything but a code id", async () => {
    await updateSupplier(userId, sgId, { code: "SG1", name: "Example Consulting Pte Ltd", country: "SG", currency: "USD", withholdingCodeId: codes["109B"] });
    expect((await db().select().from(schema.suppliers).where(eq(schema.suppliers.id, sgId)))[0].withholdingCodeId).toBe(codes["109B"]);
    await updateSupplier(userId, sgId, { code: "SG1", name: "Example Consulting Pte Ltd", country: "SG", currency: "USD", withholdingCodeId: "" });
    expect((await db().select().from(schema.suppliers).where(eq(schema.suppliers.id, sgId)))[0].withholdingCodeId).toBeNull();
    await expect(updateSupplier(userId, sgId, { code: "SG1", name: "Example Consulting Pte Ltd", withholdingCodeId: "109B" })).rejects.toThrow();
  });

  it("counts the deadline as one month after paying or crediting", () => {
    expect(oneMonthAfter("2026-10-15")).toBe("2026-11-15");
    expect(oneMonthAfter("2026-01-31")).toBe("2026-02-28");
    expect(oneMonthAfter("2026-12-20")).toBe("2027-01-20");
  });
});

let sgInv: string;
let cnInv: string;

describe("on supplier invoices", () => {
  it("deducts the tax when the invoice is posted, so the supplier is owed the rest", async () => {
    const inv = await createSupplierInvoice(userId, { supplierId: sgId, supplierInvoiceNo: "SG-100", invoiceDate: "2026-10-10", currency: "USD", exchangeRate: 4.5, lines: [{ description: "Design consultancy, Kuala Lumpur", accountCode: "6690", quantity: 1, unitPrice: 1000 }] });
    sgInv = inv.id;
    await expect(setInvoiceWithholdings(userId, sgInv, [{ codeId: codes["109B"], baseMyr: 4500, ratePct: 5 }])).rejects.toThrow(/Say why 109B is withheld at 5%/);
    await expect(setInvoiceWithholdings(userId, sgInv, [{ codeId: codes["109B"], baseMyr: 9000 }])).rejects.toThrow(/more than the invoice/);
    expect(await setInvoiceWithholdings(userId, sgInv, [{ codeId: codes["109B"], baseMyr: 4500 }])).toEqual({ withheld: "450.00", payable: "4050.00" });

    await postSupplierInvoice(sgInv, userId);
    expect(await invoice(sgInv)).toMatchObject({ status: "posted", totalMyr: "4500.00", amountPaidMyr: "450.00", withheldMyr: "450.00" });
    const [w] = await invoiceWithholdings(sgInv);
    expect(w.w).toMatchObject({ code: "109B", form: "CP37D", ratePct: "10.000", amountMyr: "450.00", creditedOn: "2026-10-10", dueOn: "2026-11-10" });
    expect(await bal("2390")).toBe(-450);
    expect(await bal("2000")).toBe(-4050);
    await expect(setInvoiceWithholdings(userId, sgInv, [])).rejects.toThrow(/before the invoice is posted/);
  });

  it("withholds both parts of section 107A on the service portion only", async () => {
    const inv = await createSupplierInvoice(userId, { supplierId: cnId, supplierInvoiceNo: "CN-200", invoiceDate: "2026-10-20", lines: [{ description: "Shop fit-out: materials RM 3,000, installation RM 2,000", accountCode: "6690", quantity: 1, unitPrice: 5000 }] });
    cnInv = inv.id;
    await setInvoiceWithholdings(userId, cnInv, [
      { codeId: codes["107A-10"], baseMyr: 2000 },
      { codeId: codes["107A-3"], baseMyr: 2000 },
    ]);
    await postSupplierInvoice(cnInv, userId);
    expect(await invoice(cnInv)).toMatchObject({ amountPaidMyr: "260.00", withheldMyr: "260.00", status: "posted" });
    expect(await bal("2390")).toBe(-710);
  });

  it("keeps the payables subledger, ageing and ledger equal, and revalues only the USD the supplier is still owed", async () => {
    const rec = await reconcilePayables();
    expect(rec.differenceSen).toBe(0);
    const ageing = await payablesAgeing("2026-10-31");
    expect(ageing.totals).toMatchObject({ total: 8790, ledger: 8790, difference: 0 });
    const sgNo = (await invoice(sgInv)).internalNo;
    expect(ageing.items.find((i) => i.ref === sgNo)?.amount).toBe(4050);

    await saveRate(userId, { currency: "USD", rateDate: "2026-10-31", rate: 4.6 });
    const p = await previewRevaluation("2026-10");
    const line = p.lines.find((l) => l.documentNo.startsWith("SG-100"))!;
    // 900 USD open (1,000 less the 100 USD the 450 ringgit withheld represents), booked at RM 4,050.
    expect([line.openForeign, line.bookedSen / 100, line.revaluedSen / 100]).toEqual([900, 4050, 4140]);
  });

  it("pays the supplier the net amount; a voided payment leaves the invoice posted with its tax withheld", async () => {
    await expect(createSupplierPayment(userId, { supplierId: sgId, paymentDate: "2026-11-02", bankAccountId, amount: 4500, allocations: [{ supplierInvoiceId: sgInv, amount: 4500 }] })).rejects.toThrow(/more than the RM 4050.00 outstanding/);
    const pay = await createSupplierPayment(userId, { supplierId: sgId, paymentDate: "2026-11-02", bankAccountId, amount: 4095, allocations: [{ supplierInvoiceId: sgInv, amount: 4095, settle: true }] });
    expect(await invoice(sgInv)).toMatchObject({ status: "paid", amountPaidMyr: "4500.00" });
    await voidSupplierPayment(userId, pay.id, "Paid from the wrong account");
    expect(await invoice(sgInv)).toMatchObject({ status: "posted", amountPaidMyr: "450.00" });
    expect((await reconcilePayables()).differenceSen).toBe(0);
  });
});

describe("remitting to LHDN", () => {
  it("lists what is owed by form with its deadline, flagging late items", async () => {
    const open = await withholdingOutstanding("2026-11-12");
    expect(open.map((l) => [l.form, l.code, l.amountMyr, l.dueOn, l.overdue])).toEqual([
      ["CP37D", "109B", "450.00", "2026-11-10", true],
      ["CP37A", "107A-10", "200.00", "2026-11-20", false],
      ["CP37A", "107A-3", "60.00", "2026-11-20", false],
    ]);
    expect(await withholdingSummary("2026-11-12")).toEqual({ owed: "710.00", overdue: "450.00", items: 3, nextDue: "2026-11-20" });
    const doc = await withholdingScheduleDoc();
    expect(doc.sheets.map((s) => [s.name, s.rows.length])).toEqual([
      ["CP37A", 2],
      ["CP37D", 1],
    ]);
  });

  it("pays one form at a time from the bank, and says which items are late", async () => {
    const open = await withholdingOutstanding("2026-11-12");
    await expect(recordRemittance(userId, { lineIds: open.map((l) => l.id), paymentDate: "2026-11-12", bankAccountId })).rejects.toThrow(/Each form is paid separately/);
    const bankBefore = await bal("1010");
    const cp37a = open.filter((l) => l.form === "CP37A").map((l) => l.id);
    const r = await recordRemittance(userId, { lineIds: cp37a, paymentDate: "2026-11-18", bankAccountId, reference: "e-WHT 0001" });
    expect(r.remittance).toMatchObject({ form: "CP37A", amountMyr: "260.00" });
    expect(r.late).toEqual([]);
    expect(await bal("2390")).toBe(-450);
    expect(await bal("1010")).toBe(bankBefore - 260);
    await expect(recordRemittance(userId, { lineIds: cp37a, paymentDate: "2026-11-18", bankAccountId })).rejects.toThrow(/already been remitted/);

    const cp37d = await recordRemittance(userId, { lineIds: open.filter((l) => l.form === "CP37D").map((l) => l.id), paymentDate: "2026-11-15", bankAccountId });
    expect(cp37d.late).toEqual([{ code: "109B", dueOn: "2026-11-10", amountMyr: "450.00" }]);
    expect(await bal("2390")).toBe(0);
    expect(await withholdingOutstanding()).toEqual([]);
    const doc = await withholdingScheduleDoc({ remittanceId: r.remittance.id });
    expect(doc.subtitle).toMatch(/CP37A · paid 2026-11-18 · ref e-WHT 0001/);
  });

  it("fixes the tax on a posted invoice, and keeps a remitted invoice from being voided", async () => {
    const [w] = await db().select().from(schema.supplierInvoiceWithholdings).where(eq(schema.supplierInvoiceWithholdings.supplierInvoiceId, cnInv));
    expect(await dbError(db().update(schema.supplierInvoiceWithholdings).set({ amountMyr: "1.00" }).where(eq(schema.supplierInvoiceWithholdings.id, w.id)))).toMatch(/cannot change/);
    expect(await dbError(db().delete(schema.supplierInvoiceWithholdings).where(eq(schema.supplierInvoiceWithholdings.id, w.id)))).toMatch(/cannot be removed/);
    await expect(voidSupplierInvoice(cnInv, userId, "Duplicate")).rejects.toThrow(/remitted to LHDN in WHT-/);
  });

  it("voids a remittance made in error, so the tax is owed again; then the invoice can be voided and its tax reversed", async () => {
    const [w] = await db().select().from(schema.supplierInvoiceWithholdings).where(eq(schema.supplierInvoiceWithholdings.supplierInvoiceId, cnInv));
    await expect(voidRemittance(userId, w.remittanceId!, "")).rejects.toThrow(/reason/);
    await voidRemittance(userId, w.remittanceId!, "Paid under the wrong form");
    expect(await bal("2390")).toBe(-260);
    expect((await withholdingOutstanding()).map((l) => l.code)).toEqual(["107A-10", "107A-3"]);

    await voidSupplierInvoice(cnInv, userId, "Duplicate of an earlier invoice");
    expect(await bal("2390")).toBe(0);
    expect(await withholdingOutstanding()).toEqual([]);
    expect((await reconcilePayables()).differenceSen).toBe(0);
  });
});
