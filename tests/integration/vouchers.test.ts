/**
 * Payment vouchers: prepared with documents, approved by someone else within their limit and with two-factor sign-in,
 * paid at the bank, and posted only when marked paid by an approver or nominated payer (never the preparer). Payments
 * recorded where they arise get a voucher of their own, and reversing a payment voids its voucher.
 */
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeDb, db, schema } from "@/lib/db";
import type { Role } from "@/lib/db/schema";
import { ringgitInWords } from "@/lib/money-words";
import { saveSettings, getSettings } from "@/lib/settings";
import { createExpense, voidExpense } from "@/lib/services/accounting";
import { accountBalances } from "@/lib/services/ledger";
import { createSupplierInvoice, createSupplierPayment, postSupplierInvoice, voidSupplierPayment } from "@/lib/services/purchasing";
import { voucherPdf } from "@/lib/services/voucher-pdf";
import {
  addAttachment,
  approveVoucher,
  cancelVoucher,
  createVoucher,
  getVoucher,
  listVouchers,
  markVoucherPaid,
  rejectVoucher,
  removeAttachment,
  sniffType,
  submitVoucher,
  updateVoucher,
} from "@/lib/services/vouchers";
import { resetDatabase } from "../helpers/db";

type U = { id: string; role: Role };
let acc: U, fm: U, dir: U;
let bankId = "";
let rentId = "";
let supplierId = "";
const PDF = Buffer.from("%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n");

async function user(role: Role, email: string, twoFactor = true): Promise<U> {
  const [u] = await db()
    .insert(schema.users)
    .values({ email, name: email.split("@")[0], role, passwordHash: "x", ...(twoFactor ? { totpEnabledAt: new Date(), totpSecret: "test-only-secret" } : {}) })
    .returning();
  return { id: u.id, role };
}
const balance = async (code: string) => ((await accountBalances(db(), { to: "2099-12-31", codes: [code] }))[0]?.netSen ?? 0) / 100;
const voucher = async (id: string) => (await db().select().from(schema.paymentVouchers).where(eq(schema.paymentVouchers.id, id)))[0];
async function postedInvoice(no: string, amount: number) {
  const inv = await createSupplierInvoice(acc.id, { supplierId, supplierInvoiceNo: no, invoiceDate: "2026-12-01", currency: "MYR", exchangeRate: 1, lines: [{ description: "Mailer boxes", accountCode: "6240", quantity: 1, unitPrice: amount }] });
  await postSupplierInvoice(inv.id, acc.id);
  return inv.id;
}

beforeAll(async () => {
  await resetDatabase();
  acc = await user("accountant", "pv-acc@example.com", false);
  fm = await user("finance_manager", "pv-fm@example.com");
  dir = await user("director", "pv-dir@example.com");
  [{ id: bankId }] = await db().select().from(schema.bankAccounts).limit(1);
  [{ id: rentId }] = await db().select().from(schema.expenseCategories).where(eq(schema.expenseCategories.name, "Rent"));
  [{ id: supplierId }] = await db()
    .insert(schema.suppliers)
    .values({ code: "PV1", name: "Example Boxes Sdn Bhd", paymentTermsDays: 30, bankName: "Example Bank", bankAccountName: "Example Boxes Sdn Bhd", bankAccountNo: "5140 1234 5678" })
    .returning();
});
afterAll(async () => {
  await closeDb();
});

describe("amount in words", () => {
  it("writes ringgit and sen the way vouchers do", () => {
    expect(ringgitInWords(125050)).toBe("Ringgit Malaysia One Thousand Two Hundred and Fifty and Sen Fifty Only");
    expect(ringgitInWords(1_000_000_00)).toBe("Ringgit Malaysia One Million Only");
    expect(ringgitInWords(2105)).toBe("Ringgit Malaysia Twenty-One and Sen Five Only");
    expect(ringgitInWords(10_015_00)).toBe("Ringgit Malaysia Ten Thousand and Fifteen Only");
  });
});

describe("supplier payment voucher", () => {
  let invoiceId = "";
  let id = "";

  it("is a draft that posts nothing, and needs a supporting document before it is submitted", async () => {
    invoiceId = await postedInvoice("BX-101", 1200);
    const before = await balance("2000");
    const v = await createVoucher(acc, "supplier", { supplierId, bankAccountId: bankId, plannedDate: "2026-12-20", amount: 1200, allocations: [{ supplierInvoiceId: invoiceId, amount: 1200 }] });
    id = v.id;
    expect(v).toMatchObject({ status: "draft", kind: "supplier", payee: "Example Boxes Sdn Bhd", amount: "1200.00", payeeAccountNo: "5140 1234 5678" });
    expect(v.voucherNo).toMatch(/^PV-\d{4}-\d{5}$/);
    expect(v.description).toContain("BX-101");
    await expect(submitVoucher(acc, id)).rejects.toThrow(/Attach at least one supporting document/);
    await expect(addAttachment(acc, id, { purpose: "support", filename: "invoice.html", data: Buffer.from("<html><script>alert(1)</script>") })).rejects.toThrow(/PDF, JPG or PNG/);
    await addAttachment(acc, id, { purpose: "support", filename: "BX-101.pdf", data: PDF });
    expect(await balance("2000")).toBe(before);
  });

  it("is approved only by someone else, within their limit and with two-factor sign-in", async () => {
    const r = await submitVoucher(acc, id);
    expect(r.status).toBe("submitted");
    // Locked while it is reviewed.
    await expect(updateVoucher(acc, id, { supplierId, bankAccountId: bankId, plannedDate: "2026-12-20", amount: 1100, allocations: [] })).rejects.toThrow(/can no longer be changed/);
    await expect(addAttachment(acc, id, { purpose: "support", filename: "more.pdf", data: PDF })).rejects.toThrow(/before the voucher is submitted/);
    await expect(approveVoucher(acc, id)).rejects.toThrow(/cannot approve/);
    const noTwoFactor = await user("director", "pv-dir2@example.com", false);
    await expect(approveVoucher(noTwoFactor, id)).rejects.toThrow(/two-factor/);
    await saveSettings("approvals", { ...(await getSettings("approvals")), financeManagerLimit: 1000 }, null);
    await expect(approveVoucher(fm, id)).rejects.toThrow(/above your approval limit/);
    await saveSettings("approvals", { ...(await getSettings("approvals")), financeManagerLimit: 20000 }, null);
    await approveVoucher(fm, id, "Matches the delivery");
    expect(await voucher(id)).toMatchObject({ status: "approved", approvedBy: fm.id, approvalNote: "Matches the delivery", journalEntryId: null });
    // Still nothing posted: approval is not payment.
    const [inv] = await db().select().from(schema.supplierInvoices).where(eq(schema.supplierInvoices.id, invoiceId));
    expect(inv.status).toBe("posted");
  });

  it("is posted only when an approver or payer marks it paid, never the preparer", async () => {
    const before = await balance("2000");
    await expect(markVoucherPaid(acc, id, { paidDate: "2026-12-21", bankReference: "IBG 555" })).rejects.toThrow(/You prepared this voucher/);
    await expect(markVoucherPaid(dir, id, { paidDate: "2026-12-21" })).rejects.toThrow(/bank's transfer reference/);
    await expect(markVoucherPaid(dir, id, { paidDate: "2099-01-01", bankReference: "IBG 555" })).rejects.toThrow(/future/);
    await addAttachment(dir, id, { purpose: "proof", filename: "transfer.png", data: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]) });
    await markVoucherPaid(dir, id, { paidDate: "2026-12-21", bankReference: "IBG 555" });
    const v = await voucher(id);
    expect(v).toMatchObject({ status: "paid", paidDate: "2026-12-21", bankReference: "IBG 555", paidBy: dir.id, sourceType: "supplier_payment", recordedDirectly: false });
    expect(v.journalEntryId).toBeTruthy();
    expect(await balance("2000")).toBe(before + 1200); // the payable is cleared (debit)
    const [inv] = await db().select().from(schema.supplierInvoices).where(eq(schema.supplierInvoices.id, invoiceId));
    expect(inv.status).toBe("paid");
    const [pay] = await db().select().from(schema.supplierPayments).where(eq(schema.supplierPayments.id, v.sourceId!));
    expect(pay).toMatchObject({ paymentDate: "2026-12-21", reference: "IBG 555" });
    // One voucher for the payment, not a second "recorded directly" one.
    expect((await db().select().from(schema.paymentVouchers).where(and(eq(schema.paymentVouchers.sourceType, "supplier_payment"), eq(schema.paymentVouchers.sourceId, pay.id)))).length).toBe(1);
    // Documents on a paid voucher are its record.
    const full = await getVoucher(id);
    expect(full!.attachments.map((a) => a.purpose).sort()).toEqual(["proof", "support"]);
    await expect(removeAttachment(acc, full!.attachments[0].id)).rejects.toThrow(/kept as its record/);
    expect(full!.lines).toEqual([expect.objectContaining({ label: "Invoice BX-101", amount: 1200, account: "2000 Accounts payable" })]);
    expect(full!.history.map((h) => h.action)).toEqual(["voucher.create", "voucher.attach", "voucher.submit", "voucher.approve", "voucher.attach", "voucher.pay"]);
  });

  it("renders a PDF with the approval record", async () => {
    const { pdf, filename } = await voucherPdf(id);
    expect(filename).toMatch(/^PV-\d{4}-\d{5}\.pdf$/);
    expect(pdf.subarray(0, 5).toString()).toBe("%PDF-");
  });

  it("is void when its payment is voided, and the invoice is open again", async () => {
    const v = await voucher(id);
    await voidSupplierPayment(dir.id, v.sourceId!, "Paid to the wrong account");
    expect(await voucher(id)).toMatchObject({ status: "void", voidReason: expect.stringContaining("wrong account") });
    const [inv] = await db().select().from(schema.supplierInvoices).where(eq(schema.supplierInvoices.id, invoiceId));
    expect(inv.status).toBe("posted");
  });
});

describe("rules between vouchers", () => {
  it("refuses a second voucher that would overpay an invoice already waiting on one", async () => {
    const inv = await postedInvoice("BX-102", 800);
    const a = await createVoucher(acc, "supplier", { supplierId, bankAccountId: bankId, plannedDate: "2026-12-22", amount: 800, allocations: [{ supplierInvoiceId: inv, amount: 800 }] });
    await addAttachment(acc, a.id, { purpose: "support", filename: "a.pdf", data: PDF });
    await submitVoucher(acc, a.id);
    const b = await createVoucher(acc, "supplier", { supplierId, bankAccountId: bankId, plannedDate: "2026-12-22", amount: 300, allocations: [{ supplierInvoiceId: inv, amount: 300 }] });
    await addAttachment(acc, b.id, { purpose: "support", filename: "b.pdf", data: PDF });
    await expect(submitVoucher(acc, b.id)).rejects.toThrow(/also on PV-/);
    await cancelVoucher(acc, b.id, "Duplicate");
    expect((await voucher(b.id)).status).toBe("cancelled");
  });

  it("goes back to the preparer when rejected, and can be corrected and submitted again", async () => {
    const v = await createVoucher(acc, "expense", { plannedDate: "2026-12-23", categoryId: rentId, payee: "Example Properties", description: "Shop rent, January", amount: 2500, paymentMethod: "bank", bankAccountId: bankId });
    await addAttachment(acc, v.id, { purpose: "support", filename: "rent.pdf", data: PDF });
    await submitVoucher(acc, v.id);
    await expect(rejectVoucher(fm, v.id, "x")).rejects.toThrow(/reason/);
    await rejectVoucher(fm, v.id, "Wrong month on the invoice");
    expect(await voucher(v.id)).toMatchObject({ status: "rejected", rejectionReason: "Wrong month on the invoice" });
    await updateVoucher(acc, v.id, { plannedDate: "2026-12-23", categoryId: rentId, payee: "Example Properties", description: "Shop rent, December", amount: 2500, paymentMethod: "bank", bankAccountId: bankId });
    expect((await voucher(v.id)).status).toBe("draft");
    await submitVoucher(acc, v.id);
    await approveVoucher(dir, v.id);
    const before = await balance("6110");
    await markVoucherPaid(fm, v.id, { paidDate: "2026-12-24", bankReference: "DUITNOW 9" });
    const paid = await voucher(v.id);
    expect(paid).toMatchObject({ status: "paid", sourceType: "expense" });
    const [exp] = await db().select().from(schema.expenses).where(eq(schema.expenses.id, paid.sourceId!));
    expect(exp).toMatchObject({ expenseDate: "2026-12-24", total: "2500.00" });
    expect(exp.reference).toContain(paid.voucherNo);
    expect(await balance("6110")).toBe(before + 2500);
    // Voiding the expense voids the voucher.
    await voidExpense(exp.id, dir.id, "Paid twice");
    expect((await voucher(v.id)).status).toBe("void");
  });

  it("needs no second approval below the payment threshold, and then the preparer pays it", async () => {
    const s = await getSettings("approvals");
    await saveSettings("approvals", { ...s, paymentThreshold: 500 }, null);
    const v = await createVoucher(acc, "expense", { plannedDate: "2026-12-23", categoryId: rentId, payee: "Example Locksmith", description: "Spare keys", amount: 300, paymentMethod: "cash" });
    await addAttachment(acc, v.id, { purpose: "support", filename: "receipt.jpg", data: Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0]) });
    expect((await submitVoucher(acc, v.id)).status).toBe("approved");
    await markVoucherPaid(acc, v.id, { paidDate: "2026-12-23" });
    expect(await voucher(v.id)).toMatchObject({ status: "paid", approvedBy: null, paymentMethod: "cash" });
    await saveSettings("approvals", s, null);
  });

  it("lets a role named as payer mark it paid", async () => {
    const s = await getSettings("approvals");
    const acc2 = await user("accountant", "pv-acc2@example.com", false);
    const v = await createVoucher(acc, "expense", { plannedDate: "2026-12-23", categoryId: rentId, payee: "Example Cleaning", description: "Deep clean", amount: 900, paymentMethod: "bank", bankAccountId: bankId });
    await addAttachment(acc, v.id, { purpose: "support", filename: "q.pdf", data: PDF });
    await submitVoucher(acc, v.id);
    await approveVoucher(fm, v.id);
    await expect(markVoucherPaid(acc2, v.id, { paidDate: "2026-12-23", bankReference: "R1" })).rejects.toThrow(/nominated payer|role named as payer/);
    await saveSettings("approvals", { ...s, voucherPayerRoles: ["accountant"] }, null);
    await markVoucherPaid(acc2, v.id, { paidDate: "2026-12-23", bankReference: "R1" });
    expect((await voucher(v.id)).paidBy).toBe(acc2.id);
    await saveSettings("approvals", s, null);
  });
});

describe("payments recorded directly", () => {
  it("get a paid voucher each, and voiding the payment voids it", async () => {
    const exp = await createExpense(acc.id, { expenseDate: "2026-12-05", categoryId: rentId, payee: "Example Stationers", description: "Pens", amount: 40, paymentMethod: "cash" });
    const [ev] = await db().select().from(schema.paymentVouchers).where(and(eq(schema.paymentVouchers.sourceType, "expense"), eq(schema.paymentVouchers.sourceId, exp.id)));
    expect(ev).toMatchObject({ status: "paid", kind: "expense", recordedDirectly: true, amount: "40.00", paymentMethod: "cash", bankAccountId: null });
    // An unpaid accrual is not a payment.
    const accrual = await createExpense(acc.id, { expenseDate: "2026-12-05", categoryId: rentId, description: "Utilities, estimate", amount: 100, paymentMethod: "unpaid" });
    expect((await db().select().from(schema.paymentVouchers).where(eq(schema.paymentVouchers.sourceId, accrual.id))).length).toBe(0);

    const inv = await postedInvoice("BX-103", 450);
    const pay = await createSupplierPayment(acc.id, { supplierId, paymentDate: "2026-12-06", bankAccountId: bankId, amount: 450, reference: "IBG 77", allocations: [{ supplierInvoiceId: inv, amount: 450 }] });
    const [pv] = await db().select().from(schema.paymentVouchers).where(and(eq(schema.paymentVouchers.sourceType, "supplier_payment"), eq(schema.paymentVouchers.sourceId, pay.id)));
    expect(pv).toMatchObject({ status: "paid", recordedDirectly: true, bankReference: "IBG 77", payeeBankName: "Example Bank" });
    await voidSupplierPayment(dir.id, pay.id, "Entered twice");
    expect((await voucher(pv.id)).status).toBe("void");

    const list = await listVouchers({ status: "paid" });
    expect(list.every((r) => r.v.status === "paid")).toBe(true);
  });
});

describe("file checks", () => {
  it("recognises PDF, PNG and JPEG by their content only", () => {
    expect(sniffType(PDF)).toBe("application/pdf");
    expect(sniffType(Buffer.from([0xff, 0xd8, 0xff, 0xdb]))).toBe("image/jpeg");
    expect(sniffType(Buffer.from("GIF89a"))).toBeNull();
    expect(sniffType(Buffer.from("<svg onload=alert(1)>"))).toBeNull();
  });
});
