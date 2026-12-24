import { eq } from "drizzle-orm";
import { paymentsDue } from "@/lib/services/payments-due";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeDb, db, schema } from "@/lib/db";
import { accountBalances } from "@/lib/services/ledger";
import {
  allocateCharges,
  createGoodsReceipt,
  createPurchaseOrder,
  createRequisition,
  convertRequisition,
  createSupplierInvoice,
  createSupplierPayment,
  invoiceLinesFromReceipt,
  payablesAgeing,
  postGoodsReceipt,
  postSupplierInvoice,
  setPurchaseOrderStatus,
  setRequisitionStatus,
  supplierPerformance,
} from "@/lib/services/purchasing";
import {
  bookStatementLine,
  createExpense,
  createManualJournal,
  importBankStatement,
  matchStatementLine,
  parseAmount,
  parseDate,
  reconciliationSuggestions,
  reconciliationSummary,
  voidExpense,
} from "@/lib/services/accounting";
import { createAccount, createBankAccount, updateAccount } from "@/lib/services/accounting-setup";
import { statementDoc } from "@/lib/services/statement-docs";
import { createAdjustment, postAdjustment } from "@/lib/services/inventory-ops";
import { profitAndLoss, trialBalance } from "@/lib/services/analytics/finance";
import { resetDatabase } from "../helpers/db";

const bal = async (code: string) => ((await accountBalances(db(), { to: "2099-12-31", codes: [code] }))[0]?.netSen ?? 0) / 100;

let userId: string;
/** Approves what userId raises: nobody approves their own documents. */
let approverId: string;
let supplierId: string;
let freightId: string;
let warehouseId: string;
let bankAccountId: string;
let vA: string;
let vB: string;

beforeAll(async () => {
  await resetDatabase();
  const [u] = await db().insert(schema.users).values({ email: "buyer@example.com", name: "Buyer", role: "super_admin", passwordHash: "x" }).returning();
  userId = u.id;
  [{ id: approverId }] = await db().insert(schema.users).values({ email: "purchasing-approver@example.com", name: "Approver", role: "finance_manager", passwordHash: "x" }).returning();
  const [s] = await db().insert(schema.suppliers).values({ code: "SUP1", name: "Atelier Batik Sdn Bhd", paymentTermsDays: 30 }).returning();
  supplierId = s.id;
  const [f] = await db().insert(schema.suppliers).values({ code: "FWD1", name: "Freight Forwarder" }).returning();
  freightId = f.id;
  const [p] = await db().insert(schema.products).values({ title: "Kebaya Sulam", source: "erp", defaultSupplierId: supplierId }).returning();
  const [a] = await db().insert(schema.variants).values({ productId: p.id, title: "Ivory / S", color: "Ivory", size: "S", price: "289.00", weightGrams: 400 }).returning();
  const [b] = await db().insert(schema.variants).values({ productId: p.id, title: "Ivory / M", color: "Ivory", size: "M", price: "289.00", weightGrams: 600 }).returning();
  vA = a.id;
  vB = b.id;
  const [wh] = await db().select().from(schema.warehouses).where(eq(schema.warehouses.code, "ERP-MAIN"));
  warehouseId = wh.id;
  const [bank] = await db().select().from(schema.bankAccounts).limit(1);
  bankAccountId = bank.id;
});
afterAll(closeDb);

describe("Landed cost allocation", () => {
  it("splits charges to the sen by value, quantity and weight", () => {
    const lines = [
      { quantity: 10, unitCostMyr: 100, weightGrams: 400 },
      { quantity: 5, unitCostMyr: 100, weightGrams: 600 },
    ];
    expect(allocateCharges(lines, [{ amount: 150, allocationMethod: "value" }])).toEqual([10000, 5000]);
    expect(allocateCharges(lines, [{ amount: 100, allocationMethod: "quantity" }])).toEqual([6667, 3333]);
    expect(allocateCharges(lines, [{ amount: 70, allocationMethod: "weight" }])).toEqual([4000, 3000]);
  });
});

describe("Purchase to pay", () => {
  let poId: string;
  let grnId: string;

  it("converts an approved requisition into a draft PO for the product's supplier", async () => {
    const r = await createRequisition(userId, { lines: [{ variantId: vA, quantity: 3, estimatedUnitCost: 95 }] });
    await setRequisitionStatus(r.id, userId, "submit");
    await expect(setRequisitionStatus(r.id, userId, "approve")).rejects.toThrow(/You raised this requisition/);
    await setRequisitionStatus(r.id, approverId, "approve");
    const pos = await convertRequisition(r.id, userId);
    expect(pos).toHaveLength(1);
  });

  it("receives stock with landed costs: weighted-average cost, stock, ledger", async () => {
    const po = await createPurchaseOrder(userId, {
      supplierId,
      orderDate: "2026-12-01",
      expectedDate: "2026-12-10",
      lines: [
        { variantId: vA, quantity: 10, unitCost: 100 },
        { variantId: vB, quantity: 5, unitCost: 100 },
      ],
    });
    poId = po.id;
    await expect(createGoodsReceipt(userId, { purchaseOrderId: poId, warehouseId, receivedDate: "2026-12-08", lines: [], charges: [] })).rejects.toThrow(/at least one line/);
    await setPurchaseOrderStatus(poId, approverId, "approve");
    const lines = await db().select().from(schema.purchaseOrderLines).where(eq(schema.purchaseOrderLines.purchaseOrderId, poId));
    const grn = await createGoodsReceipt(userId, {
      purchaseOrderId: poId,
      warehouseId,
      receivedDate: "2026-12-08",
      lines: lines.map((l) => ({ purchaseOrderLineId: l.id, quantity: l.quantity })),
      charges: [
        { chargeType: "shipping", amount: 150, allocationMethod: "value", supplierId: freightId },
        { chargeType: "import_duty", amount: 75, allocationMethod: "quantity" },
      ],
    });
    grnId = grn.id;
    const res = await postGoodsReceipt(grn.id, userId);
    expect(res.inventoryValue).toBe(1725); // 1,500 goods + 225 landed
    const [a] = await db().select().from(schema.variants).where(eq(schema.variants.id, vA));
    expect(Number(a.avgCost)).toBeCloseTo(115, 4); // 100 + 10 freight + 5 duty
    const [lvl] = await db().select().from(schema.stockLevels).where(eq(schema.stockLevels.variantId, vA));
    expect(lvl.onHand).toBe(10);
    expect(await bal("1200")).toBe(1725);
    expect(await bal("2100")).toBe(-1725);
    const [po2] = await db().select().from(schema.purchaseOrders).where(eq(schema.purchaseOrders.id, poId));
    expect(po2.status).toBe("received");
    await expect(postGoodsReceipt(grn.id, userId)).rejects.toThrow(/already posted/);
  });

  it("supplier invoices clear goods-received-not-invoiced into payables; payments settle them", async () => {
    const goods = await invoiceLinesFromReceipt(grnId);
    const inv = await createSupplierInvoice(userId, { supplierId, supplierInvoiceNo: "INV-778", goodsReceiptId: grnId, invoiceDate: "2026-12-09", lines: goods });
    await postSupplierInvoice(inv.id, userId);
    const freight = await createSupplierInvoice(userId, {
      supplierId: freightId,
      supplierInvoiceNo: "F-1",
      invoiceDate: "2026-12-09",
      lines: [
        { description: "Freight", accountCode: "2100", quantity: 1, unitPrice: 150 },
        { description: "Duty", accountCode: "2100", quantity: 1, unitPrice: 75 },
      ],
    });
    await postSupplierInvoice(freight.id, userId);
    expect(await bal("2100")).toBe(0);
    expect(await bal("2000")).toBe(-1725);
    expect((await payablesAgeing()).reduce((a, r) => a + r.total, 0)).toBe(1725);
    await expect(createSupplierPayment(userId, { supplierId, paymentDate: "2026-12-20", bankAccountId, amount: 2000, allocations: [{ supplierInvoiceId: inv.id, amount: 2000 }] })).rejects.toThrow(/outstanding/);
    await createSupplierPayment(userId, { supplierId, paymentDate: "2026-12-20", bankAccountId, amount: 1500, reference: "IBG 123", allocations: [{ supplierInvoiceId: inv.id, amount: 1500 }] });
    const [paid] = await db().select().from(schema.supplierInvoices).where(eq(schema.supplierInvoices.id, inv.id));
    expect(paid.status).toBe("paid");
    expect(await bal("2000")).toBe(-225);
    expect(await bal("1010")).toBe(-1500);
    const [perf] = await supplierPerformance(supplierId);
    expect(perf).toMatchObject({ spend: 1500, fillRate: 1, onTimeRate: 1, avgLeadDays: 7 });

    // Payments due: the freight invoice is still to pay, the goods invoice shows as paid, and the list agrees with 2000.
    const due = await paymentsDue({ today: "2026-12-24", paidFrom: "2026-12-01", paidTo: "2026-12-31", payroll: false });
    expect(due.rows.find((r) => r.key === `inv:${freight.id}`)).toMatchObject({ status: "unpaid", type: "supplier", amount: 225 });
    expect(due.rows.some((r) => r.key === `inv:${inv.id}`)).toBe(false);
    expect(due.rows.find((r) => r.type === "supplier" && r.status === "paid")).toMatchObject({ amount: 1500, paidOn: "2026-12-20", paidReference: "IBG 123" });
    expect(due.checks.find((c) => c.account === "2000")).toMatchObject({ list: 225, ledger: 225, difference: 0 });
    expect(due.totals.unpaid).toBe(225);
  });

  it("stock adjustments post shrinkage at average cost", async () => {
    const adj = await createAdjustment(userId, { warehouseId, reason: "write_off", lines: [{ variantId: vA, quantity: 1 }] });
    await postAdjustment(adj.id, userId);
    expect(await bal("5060")).toBe(115);
    expect(await bal("1200")).toBe(1610);
  });
});

describe("Accounting operations", () => {
  it("expenses post to their category account and can be voided", async () => {
    const [cat] = await db().select().from(schema.expenseCategories).where(eq(schema.expenseCategories.name, "Advertising"));
    const e = await createExpense(userId, { expenseDate: "2026-12-12", categoryId: cat.id, description: "Meta ads", amount: 300, paymentMethod: "bank", bankAccountId });
    expect(await bal("6410")).toBe(300);
    const pl = await profitAndLoss({ start: "2026-12-01", end: "2026-12-31" });
    expect(pl.totalMarketing).toBe(300);
    await voidExpense(e.id, userId, "Duplicate");
    expect(await bal("6410")).toBe(0);
    await createExpense(userId, { expenseDate: "2026-12-12", categoryId: cat.id, description: "Meta ads", amount: 300, paymentMethod: "bank", bankAccountId });
  });

  it("manual journals must balance", async () => {
    await expect(createManualJournal(userId, { date: "2026-12-01", description: "Bad", lines: [{ accountCode: "3000", credit: 10 }, { accountCode: "1010", debit: 9 }] })).rejects.toThrow(/must equal/);
    await createManualJournal(userId, { date: "2026-12-01", description: "Capital injection", lines: [{ accountCode: "1010", debit: 5000 }, { accountCode: "3000", credit: 5000 }] });
    expect(await bal("3000")).toBe(-5000);
  });

  it("imports a bank statement without duplicates and reconciles it", async () => {
    expect(parseDate("09/12/2026", "DD/MM/YYYY")).toBe("2026-12-09");
    expect(parseDate("9 Dec 2026", "DD MMM YYYY")).toBe("2026-12-09");
    expect(parseDate("31/02/2026", "DD/MM/YYYY")).toBeNull();
    expect(parseAmount("(1,500.00)")).toBe(-1500);
    expect(parseAmount("1,500.00 DR")).toBe(-1500);
    const csv = "Date,Description,Debit,Credit,Balance\n01/12/2026,CAPITAL,,5000.00,5000.00\n12/12/2026,FACEBOOK ADS,300.00,,4700.00\n20/12/2026,IBG ATELIER,1500.00,,3200.00\n21/12/2026,SERVICE CHARGE,1.00,,3199.00\n";
    const mapping = { date: "Date", description: "Description", moneyIn: "Credit", moneyOut: "Debit", balance: "Balance", dateFormat: "DD/MM/YYYY" as const };
    const first = await importBankStatement(userId, bankAccountId, csv, mapping);
    expect(first).toMatchObject({ imported: 4, duplicates: 0 });
    const again = await importBankStatement(userId, bankAccountId, csv, mapping);
    expect(again).toMatchObject({ imported: 0, duplicates: 4 });

    const suggestions = await reconciliationSuggestions(bankAccountId);
    expect(suggestions.size).toBe(3);
    for (const [statementId, cands] of suggestions) await matchStatementLine(userId, statementId, cands[0].journal_line_id);
    const [charge] = await db().select().from(schema.bankStatementLines).where(eq(schema.bankStatementLines.description, "SERVICE CHARGE"));
    await bookStatementLine(userId, charge.id, { description: "Bank charge", lines: [{ accountCode: "6610", amount: -1 }] });
    const sum = await reconciliationSummary(bankAccountId, "2026-12-31");
    expect(sum).toMatchObject({ ledgerBalance: 3199, statementBalance: 3199, unmatchedStatementLines: 0, unmatchedLedgerLines: 0 });
  });

  it("keeps a newest-first statement in date order for the latest balance", async () => {
    const [b] = await db().insert(schema.bankAccounts).values({ name: "Card account", accountId: (await db().select().from(schema.accounts).where(eq(schema.accounts.code, "1000")))[0].id }).returning();
    // Newest first, two lines on the last day: the latest balance is the first row of the file.
    const csv = "Date,Description,Amount,Balance\n05/12/2026,REFUND,20.00,120.00\n05/12/2026,FEE,-5.00,100.00\n01/12/2026,OPENING,105.00,105.00\n";
    await importBankStatement(userId, b.id, csv, { date: "Date", description: "Description", amount: "Amount", balance: "Balance", dateFormat: "DD/MM/YYYY" });
    expect((await reconciliationSummary(b.id, "2026-12-31")).statementBalance).toBe(120);
    await db().delete(schema.bankAccounts).where(eq(schema.bankAccounts.id, b.id));
  });

  it("maintains the chart of accounts without breaking automatic postings", async () => {
    await expect(createAccount(userId, { code: "1720", name: "Studio hire", group: "expense:opex" })).rejects.toThrow();
    await expect(createAccount(userId, { code: "6720", name: "Studio hire", group: "expense:bank" })).rejects.toThrow();
    const acc = await createAccount(userId, { code: "6720", name: "Studio hire", group: "expense:opex" });
    expect(acc).toMatchObject({ type: "expense", subtype: "opex", cashFlowCategory: "operating" });
    const [sys] = await db().select().from(schema.accounts).where(eq(schema.accounts.code, "6610"));
    await expect(updateAccount(userId, sys.id, { isActive: false })).rejects.toThrow(/System accounts/);
    await expect(updateAccount(userId, sys.id, { subtype: "marketing" })).rejects.toThrow(/System accounts/);
    await updateAccount(userId, sys.id, { name: "Bank and card charges" });
    await createManualJournal(userId, { date: "2026-12-02", description: "Studio deposit", lines: [{ accountCode: "6720", debit: 50 }, { accountCode: "1010", credit: 50 }] });
    await expect(updateAccount(userId, acc.id, { isActive: false })).rejects.toThrow(/balance/);
    await createManualJournal(userId, { date: "2026-12-03", description: "Reclassify", lines: [{ accountCode: "6690", debit: 50 }, { accountCode: "6720", credit: 50 }] });
    expect((await updateAccount(userId, acc.id, { isActive: false })).isActive).toBe(false);
  });

  it("adds bank accounts with their own ledger account and no full account numbers", async () => {
    await expect(createBankAccount(userId, { name: "Savings", accountNoMasked: "514012345678", accountCode: "new" })).rejects.toThrow(/last 4 digits/);
    await expect(createBankAccount(userId, { name: "Duplicate", accountCode: "1010" })).rejects.toThrow(/already uses/);
    const b = await createBankAccount(userId, { name: "Savings", bankName: "Example Bank", accountNoMasked: "****5678", accountCode: "new" });
    const [gl] = await db().select().from(schema.accounts).where(eq(schema.accounts.id, b.accountId));
    expect(gl).toMatchObject({ code: "1011", subtype: "bank", cashFlowCategory: "cash" });
  });

  it("statements as documents match the analytics and balance", async () => {
    const p = { start: "2026-12-01", end: "2026-12-31" };
    const pl = await profitAndLoss(p);
    const doc = await statementDoc("pl", p);
    const net = doc.sheets[0].rows.find((r) => r.section === "Net profit");
    expect(net?.amount).toBe(pl.netProfit);
    const bs = await statementDoc("bs", { start: "2026-12-31", end: "2026-12-31" });
    const rows = bs.sheets[0].rows;
    expect(rows.find((r) => r.section === "Total assets")?.amount).toBe(rows.find((r) => r.section === "Liabilities and equity")?.amount);
  });

  it("the ledger stays balanced", async () => {
    expect((await trialBalance("2099-12-31")).balanced).toBe(true);
  });
});
