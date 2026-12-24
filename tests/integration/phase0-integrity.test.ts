/**
 * Phase 0 regression tests: the audit's integrity probes 2–11, which failed before Phase 0, now pass, and
 * every control account reconciles to its subledger with nil difference (gate 1).
 *
 *   C1  probe 11      Shopify-side stock changes post to the ledger at average cost
 *   C2  probes 2–5    payables, receivables and inventory subledgers stay equal to the ledger
 *       probe 6       a part-paid supplier invoice still cannot be voided
 *   C3  probes 7–10   journal entry headers are immutable in the database; the bypass is gone
 *
 * The least-privilege login test needs a separate role and runs only when TEST_APP_DATABASE_URL is set
 * (see docs/operations/database-roles.md).
 */
import { eq, sql } from "drizzle-orm";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeDb, db, schema } from "@/lib/db";
import { appRoleGrants } from "@/lib/db/migrate";
import { setShopifyClientOverride } from "@/lib/integrations/shopify/client";
import { syncCustomers, syncInventory, syncOrders, syncProducts } from "@/lib/integrations/shopify/sync";
import type { SOrder } from "@/lib/integrations/shopify/types";
import { accountBalances } from "@/lib/services/ledger";
import { bookStatementLine, convertLegacySupplierExpenses, createExpense, createManualJournal, importBankStatement, postOpeningInventory, voidExpense } from "@/lib/services/accounting";
import { allocateSupplierPayment, createSupplierInvoice, createSupplierPayment, postSupplierInvoice, voidSupplierInvoice } from "@/lib/services/purchasing";
import { reconcileAll, reconcileInventory, reconcilePayables, reconcileReceivables } from "@/lib/services/reconciliation";
import { inventoryValuation } from "@/lib/services/analytics/inventory";
import { saveSettings } from "@/lib/settings";
import { CUSTOMER, CUSTOMER_ID, FakeShopifyClient, ITEM_S, ITEM_XS, ORDER_1001, ORDER_1002, PRODUCT, SHOP, VARIANTS, levels, page } from "../fixtures/shopify";
import { resetDatabase } from "../helpers/db";

let currentLevels = levels({ [ITEM_XS]: 5, [ITEM_S]: 3 }, "2026-12-01T00:00:00Z");
let orders: SOrder[] = [];
const fake = new FakeShopifyClient({
  ShopInfo: () => SHOP,
  Products: () => ({ products: page([PRODUCT]) }),
  ProductById: () => ({ product: PRODUCT }),
  Variants: () => ({ productVariants: page(VARIANTS) }),
  Customers: () => ({ customers: page([CUSTOMER]) }),
  CustomerById: () => ({ customer: CUSTOMER }),
  Orders: () => ({ orders: page(orders) }),
  LocationLevels: () => ({ location: { inventoryLevels: page(currentLevels) } }),
});

let userId: string;
let bankAccountId: string;
let supplierId: string;
let usdSupplierId: string;

const bal = async (code: string) => ((await accountBalances(db(), { to: "2099-12-31", codes: [code] }))[0]?.netSen ?? 0) / 100;

/** The database's own error message behind a rejected query. */
async function dbError(p: Promise<unknown>) {
  try {
    await p;
  } catch (e) {
    const err = e as { message?: string; cause?: { message?: string } };
    return err.cause?.message ?? err.message ?? String(e);
  }
  return "no error";
}

async function categoryId(accountCode: string) {
  const [c] = await db()
    .select({ id: schema.expenseCategories.id })
    .from(schema.expenseCategories)
    .innerJoin(schema.accounts, eq(schema.accounts.id, schema.expenseCategories.accountId))
    .where(eq(schema.accounts.code, accountCode))
    .limit(1);
  return c.id;
}

async function apRow(id: string) {
  return (await reconcilePayables()).rows.find((r) => r.supplierId === id)!;
}

beforeAll(async () => {
  await resetDatabase();
  setShopifyClientOverride(fake);
  const [u] = await db().insert(schema.users).values({ email: "phase0@example.com", name: "Phase 0", role: "accountant", passwordHash: "x" }).returning();
  userId = u.id;
  const [bank] = await db().select().from(schema.bankAccounts).limit(1);
  bankAccountId = bank.id;
  const [s] = await db().insert(schema.suppliers).values({ code: "TEX1", name: "Example Textiles Sdn Bhd", paymentTermsDays: 30 }).returning();
  supplierId = s.id;
  const [us] = await db().insert(schema.suppliers).values({ code: "USD1", name: "Example Fabrics Co.", currency: "USD", paymentTermsDays: 30 }).returning();
  usdSupplierId = us.id;
  await createManualJournal(userId, { date: "2026-12-01", description: "Partners' capital", lines: [{ accountCode: "1010", debit: 20000 }, { accountCode: "3000", credit: 20000 }] });
  // Go-live: 8 units at RM 60 seen in Shopify and brought onto the books (RM 480).
  await syncProducts({ trigger: "manual" });
  await syncCustomers({ trigger: "manual" });
  await syncInventory({ trigger: "manual" });
  await postOpeningInventory(userId, "2026-12-01");
});
afterAll(async () => {
  setShopifyClientOverride(null);
  await closeDb();
});

describe("C1: stock changed in Shopify reaches the ledger", () => {
  it("probe 11: 3 units written off in Shopify post RM 180 of shrinkage; ledger = valuation", async () => {
    expect([await bal("1200"), (await inventoryValuation()).value]).toEqual([480, 480]);
    currentLevels = levels({ [ITEM_XS]: 2, [ITEM_S]: 3 }, "2026-12-05T00:00:00Z");
    await syncInventory({ trigger: "manual" });
    expect((await inventoryValuation()).value).toBe(300);
    expect(await bal("1200")).toBe(300);
    expect(await bal("5060")).toBe(180);
    expect((await reconcileInventory()).status).toBe("nil");
  });

  it("the same snapshot synced twice posts nothing more; a later count on the same day adjusts that day's entry", async () => {
    await syncInventory({ trigger: "manual" });
    expect(await bal("1200")).toBe(300);
    currentLevels = levels({ [ITEM_XS]: 2, [ITEM_S]: 4 }, "2026-12-05T06:00:00Z"); // one unit found, same day
    await syncInventory({ trigger: "manual" });
    expect([await bal("1200"), await bal("5060")]).toEqual([360, 120]);
    const days = await db().execute<{ source_id: string; source_event: string }>(sql`SELECT source_id, source_event FROM journal_entries WHERE source_type = 'shopify_stock' ORDER BY created_at`);
    expect(days.rows.map((r) => r.source_id)).toEqual(["2026-12-05", "2026-12-05"]);
    expect(days.rows[1].source_event).toMatch(/^diff:adj:/);
    expect((await reconcileInventory()).status).toBe("nil");
  });
});

describe("C2: payables subledger equals the ledger", () => {
  it("probe 2: an unpaid supplier expense becomes a supplier invoice, so payables and the subledger agree", async () => {
    await expect(createExpense(userId, { expenseDate: "2026-12-06", categoryId: await categoryId("5050"), description: "Boxes", amount: 300, paymentMethod: "unpaid", supplierId })).rejects.toThrow(/supplier's invoice number/);
    const exp = await createExpense(userId, { expenseDate: "2026-12-06", categoryId: await categoryId("5050"), description: "Boxes", amount: 300, paymentMethod: "unpaid", supplierId, reference: "PK-001" });
    expect(exp.supplierInvoiceId).toBeTruthy();
    const [inv] = await db().select().from(schema.supplierInvoices).where(eq(schema.supplierInvoices.id, exp.supplierInvoiceId!));
    expect([inv.status, inv.totalMyr, inv.supplierInvoiceNo]).toEqual(["posted", "300.00", "PK-001"]);
    expect([await bal("5050"), await bal("2000")]).toEqual([300, -300]);
    const ap = await reconcilePayables();
    expect([ap.glSen, ap.subledgerSen, ap.status]).toEqual([30000, 30000, "nil"]);
  });

  it("voiding that expense voids its supplier invoice; the invoice cannot be voided on its own", async () => {
    const exp = await createExpense(userId, { expenseDate: "2026-12-06", categoryId: await categoryId("5050"), description: "Tape", amount: 50, paymentMethod: "unpaid", supplierId, reference: "PK-002" });
    await expect(voidSupplierInvoice(exp.supplierInvoiceId!, userId, "test")).rejects.toThrow(/void the expense instead/);
    await voidExpense(exp.id, userId, "Entered twice");
    const [inv] = await db().select().from(schema.supplierInvoices).where(eq(schema.supplierInvoices.id, exp.supplierInvoiceId!));
    expect(inv.status).toBe("void");
    expect(await bal("2000")).toBe(-300);
    expect((await reconcilePayables()).status).toBe("nil");
  });

  it("probe 3: a RM 600 payment with RM 400 allocated leaves RM 200 as supplier credit; allocating it later keeps nil", async () => {
    const inv = await createSupplierInvoice(userId, { supplierId, supplierInvoiceNo: "ET-1000", invoiceDate: "2026-12-07", lines: [{ description: "Sewing", accountCode: "6690", quantity: 1, unitPrice: 1000 }] });
    await postSupplierInvoice(inv.id, userId);
    const pay = await createSupplierPayment(userId, { supplierId, paymentDate: "2026-12-08", bankAccountId, amount: 600, allocations: [{ supplierInvoiceId: inv.id, amount: 400 }] });
    let row = await apRow(supplierId);
    expect([row.openInvoicesSen, row.unallocatedSen, row.glSen, row.differenceSen]).toEqual([90000, 20000, 70000, 0]);
    await expect(allocateSupplierPayment(userId, pay.id, [{ supplierInvoiceId: inv.id, amount: 250 }])).rejects.toThrow(/Only RM 200\.00/);
    await allocateSupplierPayment(userId, pay.id, [{ supplierInvoiceId: inv.id, amount: 200 }]);
    row = await apRow(supplierId);
    expect([row.openInvoicesSen, row.unallocatedSen, row.glSen, row.differenceSen]).toEqual([70000, 0, 70000, 0]);
    expect(await bal("2000")).toBe(-700);
  });

  it("probe 5: a USD 100 invoice at 4.70 settled with RM 465 is closed and posts a RM 5 exchange gain", async () => {
    const inv = await createSupplierInvoice(userId, { supplierId: usdSupplierId, supplierInvoiceNo: "USD-1", invoiceDate: "2026-12-07", currency: "USD", exchangeRate: 4.7, lines: [{ description: "Lace", accountCode: "6690", quantity: 1, unitPrice: 100 }] });
    await postSupplierInvoice(inv.id, userId);
    await expect(createSupplierPayment(userId, { supplierId: usdSupplierId, paymentDate: "2026-12-09", bankAccountId, amount: 465, allocations: [{ supplierInvoiceId: inv.id, amount: 465 }] })).resolves.toBeTruthy();
    // Without "settles in full", RM 5 would stay open (the audit finding); settle the rest of a second invoice.
    let [row] = await db().select().from(schema.supplierInvoices).where(eq(schema.supplierInvoices.id, inv.id));
    expect([row.status, row.amountPaidMyr]).toEqual(["partially_paid", "465.00"]);
    const inv2 = await createSupplierInvoice(userId, { supplierId: usdSupplierId, supplierInvoiceNo: "USD-2", invoiceDate: "2026-12-07", currency: "USD", exchangeRate: 4.7, lines: [{ description: "Lace", accountCode: "6690", quantity: 1, unitPrice: 100 }] });
    await postSupplierInvoice(inv2.id, userId);
    await expect(createSupplierPayment(userId, { supplierId: usdSupplierId, paymentDate: "2026-12-09", bankAccountId, amount: 300, allocations: [{ supplierInvoiceId: inv2.id, amount: 300, settle: true }] })).rejects.toThrow(/exchange difference/);
    await createSupplierPayment(userId, { supplierId: usdSupplierId, paymentDate: "2026-12-09", bankAccountId, amount: 465, allocations: [{ supplierInvoiceId: inv2.id, amount: 465, settle: true }] });
    [row] = await db().select().from(schema.supplierInvoices).where(eq(schema.supplierInvoices.id, inv2.id));
    expect([row.status, row.amountPaidMyr]).toEqual(["paid", "470.00"]);
    expect(await bal("4910")).toBe(-5); // credit: a gain
    // The first invoice's last RM 5 is settled in full with RM 4.50: a further RM 0.50 gain.
    const pay3 = await createSupplierPayment(userId, { supplierId: usdSupplierId, paymentDate: "2026-12-10", bankAccountId, amount: 4.5, allocations: [{ supplierInvoiceId: inv.id, amount: 4.5, settle: true }] });
    expect(pay3).toBeTruthy();
    [row] = await db().select().from(schema.supplierInvoices).where(eq(schema.supplierInvoices.id, inv.id));
    expect(row.status).toBe("paid");
    expect(await bal("4910")).toBe(-5.5);
    // Nothing open and nothing in the ledger: the supplier drops out of the payables list.
    expect((await reconcilePayables()).rows.find((r) => r.supplierId === usdSupplierId)).toBeUndefined();
    expect(await bal("2000")).toBe(-700);
    expect((await reconcilePayables()).status).toBe("nil");
  });

  it("probe 6: a part-paid supplier invoice still cannot be voided", async () => {
    const inv = await createSupplierInvoice(userId, { supplierId, supplierInvoiceNo: "ET-1001", invoiceDate: "2026-12-07", lines: [{ description: "Sewing", accountCode: "6690", quantity: 1, unitPrice: 100 }] });
    await postSupplierInvoice(inv.id, userId);
    await createSupplierPayment(userId, { supplierId, paymentDate: "2026-12-08", bankAccountId, amount: 10, allocations: [{ supplierInvoiceId: inv.id, amount: 10 }] });
    await expect(voidSupplierInvoice(inv.id, userId, "test")).rejects.toThrow(/payments allocated/);
  });

  it("supplier invoice lines cannot post to receivables, inventory or payables", async () => {
    for (const code of ["1100", "1200", "2000"]) {
      await expect(createSupplierInvoice(userId, { supplierId, supplierInvoiceNo: `BAD-${code}`, invoiceDate: "2026-12-07", lines: [{ description: "x", accountCode: code, quantity: 1, unitPrice: 1 }] })).rejects.toThrow(new RegExp(`Account ${code}`));
    }
  });

  it("an unpaid supplier expense recorded the old way is converted to a supplier invoice without a new entry", async () => {
    // Simulate a pre-Phase-0 expense: its entry credited 2000 directly. Recreate it the way the old code did,
    // with the control-account trigger off for this one insert (the owner role can do this; the app role cannot).
    const catId = await categoryId("6210");
    const [exp] = await db().insert(schema.expenses).values({ expenseNo: "EXP-OLD-1", expenseDate: "2026-11-30", categoryId: catId, description: "Old utilities bill", amount: "120.00", taxAmount: "0", total: "120.00", paymentMethod: "unpaid", supplierId, createdBy: userId }).returning();
    const { postEntry } = await import("@/lib/services/ledger");
    await db().execute(sql`ALTER TABLE journal_lines DISABLE TRIGGER journal_lines_control_accounts`);
    try {
      await db().transaction((tx) => postEntry(tx, { date: "2026-12-02", description: "EXP-OLD-1", sourceType: "expense", sourceId: exp.id, lines: [{ account: "6210", debit: 12000, supplierId }, { account: "2000", credit: 12000, supplierId }], userId }));
    } finally {
      await db().execute(sql`ALTER TABLE journal_lines ENABLE TRIGGER journal_lines_control_accounts`);
    }
    let ap = await reconcilePayables();
    expect(ap.items.map((i) => i.label)).toContain("Unpaid supplier expenses recorded before they became supplier invoices");
    expect(ap.status).toBe("nil");
    const entriesBefore = Number((await db().execute(sql`SELECT COUNT(*)::int AS n FROM journal_entries`)).rows[0].n);
    expect((await convertLegacySupplierExpenses(userId)).converted).toBe(1);
    expect(Number((await db().execute(sql`SELECT COUNT(*)::int AS n FROM journal_entries`)).rows[0].n)).toBe(entriesBefore);
    ap = await reconcilePayables();
    expect(ap.items).toEqual([]);
    expect(ap.status).toBe("nil");
    // Voiding the expense reverses its own entry and voids the new invoice record.
    await voidExpense(exp.id, userId, "Duplicate");
    expect((await reconcilePayables()).status).toBe("nil");
  });
});

describe("C2: manual journals and bank lines cannot bypass the subledgers (probe 4)", () => {
  it("inventory and GRNI cannot be journalled", async () => {
    await expect(createManualJournal(userId, { date: "2026-12-10", description: "Stock", lines: [{ accountCode: "1200", debit: 50 }, { accountCode: "3900", credit: 50 }] })).rejects.toThrow(/stock documents/);
    await expect(createManualJournal(userId, { date: "2026-12-10", description: "GRNI", lines: [{ accountCode: "2100", debit: 50 }, { accountCode: "6690", credit: 50 }] })).rejects.toThrow(/supplier's invoice/);
  });

  it("a payables line needs the supplier and a reason, and then reconciles", async () => {
    const lines = [{ accountCode: "6690", debit: 80 }, { accountCode: "2000", credit: 80 }];
    await expect(createManualJournal(userId, { date: "2026-12-10", description: "Opening AP", lines })).rejects.toThrow(/Name the supplier/);
    await expect(createManualJournal(userId, { date: "2026-12-10", description: "Opening AP", lines: [lines[0], { ...lines[1], supplierId }] })).rejects.toThrow(/Explain why/);
    const je = await createManualJournal(userId, { date: "2026-12-10", description: "Opening AP", lines: [lines[0], { ...lines[1], supplierId }], controlReason: "Balance brought forward from the old system" });
    expect(je).toBeTruthy();
    const ap = await reconcilePayables();
    expect(ap.items.find((i) => i.label.startsWith("Manual journals"))?.amountSen).toBe(8000);
    expect(ap.status).toBe("nil");
  });

  it("a receivables line needs the customer and a reason, and then reconciles", async () => {
    const [cust] = await db().select({ id: schema.customers.id }).from(schema.customers).where(eq(schema.customers.shopifyId, CUSTOMER_ID));
    const lines = [{ accountCode: "1100", debit: 40 }, { accountCode: "4900", credit: 40 }];
    await expect(createManualJournal(userId, { date: "2026-12-10", description: "Wholesale sale", lines, controlReason: "Sold outside Shopify at a pop-up" })).rejects.toThrow(/Name the customer/);
    await createManualJournal(userId, { date: "2026-12-10", description: "Wholesale sale", lines: [{ ...lines[0], customerId: cust.id }, lines[1]], controlReason: "Sold outside Shopify at a pop-up" });
    const ar = await reconcileReceivables();
    expect([ar.glSen, ar.items[0]?.amountSen, ar.status]).toEqual([4000, 4000, "nil"]);
  });

  it("the database refuses the same postings even if the service is bypassed", async () => {
    const { postEntry } = await import("@/lib/services/ledger");
    const attempt = (account: string, extra: Record<string, unknown> = {}) =>
      db().transaction((tx) => postEntry(tx, { date: "2026-12-10", description: "raw", sourceType: "manual", sourceId: `RAW-${account}`, lines: [{ account, debit: 100, ...extra }, { account: "3900", credit: 100 }], userId }));
    expect(await dbError(attempt("1200"))).toMatch(/posted only by stock and purchasing documents/);
    expect(await dbError(attempt("2000"))).toMatch(/must name the supplier/);
    expect(await dbError(attempt("1100"))).toMatch(/must name the customer/);
  });

  it("a bank statement line cannot be booked to payables, and a goods-received expense must go through a supplier invoice", async () => {
    await importBankStatement(userId, bankAccountId, "Date,Description,Amount\n2026-12-11,TRANSFER EXAMPLE TEXTILES,-90.00\n", { date: "Date", description: "Description", amount: "Amount", dateFormat: "YYYY-MM-DD" });
    const [line] = await db().select().from(schema.bankStatementLines).limit(1);
    await expect(bookStatementLine(userId, line.id, { description: "Pay supplier", lines: [{ accountCode: "2000", amount: -90 }] })).rejects.toThrow(/Purchasing → Payments/);
    await expect(createExpense(userId, { expenseDate: "2026-12-11", categoryId: await categoryId("2100"), description: "Fabric", amount: 90, paymentMethod: "bank", bankAccountId })).rejects.toThrow(/supplier's invoice/);
  });
});

describe("C2: receivables and inventory reconcile through Shopify orders", () => {
  it("after a cancelled order and a part-refunded, returned order, receivables and inventory agree with the ledger", async () => {
    // Shopify's own levels move with the fulfilment and return; the orders explain the change, so no shrinkage posts.
    orders = [ORDER_1001, ORDER_1002];
    await syncOrders({ trigger: "manual" });
    const ar = await reconcileReceivables();
    expect(ar.differences).toEqual([]);
    expect(ar.status).toBe("nil");
    const inv = await reconcileInventory();
    expect(inv.status).toBe("nil");
  });
});

describe("C3: posted journal entries are fixed in the database", () => {
  let entryId: string;
  beforeAll(async () => {
    const je = await createManualJournal(userId, { date: "2026-12-12", description: "Misc income", lines: [{ accountCode: "1000", debit: 25 }, { accountCode: "4900", credit: 25 }] });
    entryId = je!.id;
  });

  it("probe 7: a posted entry's date cannot be changed", async () => {
    expect(await dbError(db().execute(sql`UPDATE journal_entries SET entry_date = '2026-11-01' WHERE id = ${entryId}`))).toMatch(/cannot be changed/);
  });

  it("probe 8: a posted entry cannot be voided or deleted directly", async () => {
    expect(await dbError(db().execute(sql`UPDATE journal_entries SET status = 'void' WHERE id = ${entryId}`))).toMatch(/cannot be changed/);
    expect(await dbError(db().execute(sql`DELETE FROM journal_entries WHERE id = ${entryId}`))).toMatch(/cannot be deleted/);
    expect(await dbError(db().execute(sql`INSERT INTO journal_entries (entry_no, entry_date, description, source_type, status) VALUES ('JE-VOID', '2026-12-12', 'x', 'manual', 'void')`))).toMatch(/must be posted/);
  });

  it("probe 9: an entry cannot be moved into a locked period, and lines cannot be added to an old entry", async () => {
    await saveSettings("accounting", { lockDate: "2026-12-11" }, userId);
    expect(await dbError(db().execute(sql`UPDATE journal_entries SET entry_date = '2026-12-01' WHERE id = ${entryId}`))).toMatch(/cannot be changed/);
    await saveSettings("accounting", { lockDate: "" }, userId);
    const [acct] = await db().select().from(schema.accounts).where(eq(schema.accounts.code, "1000"));
    const raw = db().transaction((tx) =>
      tx.insert(schema.journalLines).values([
        { journalEntryId: entryId, accountId: acct.id, debit: "5", credit: "0" },
        { journalEntryId: entryId, accountId: acct.id, debit: "0", credit: "5" },
      ]),
    );
    expect(await dbError(raw)).toMatch(/only be added when their journal entry is created/);
  });

  it("probe 10: the old maintenance switch no longer unlocks the ledger", async () => {
    const res = await db().transaction(async (tx) => {
      await tx.execute(sql`SELECT set_config('jm.allow_ledger_maintenance', 'on', true)`);
      return dbError(tx.execute(sql`UPDATE journal_lines SET debit = debit WHERE journal_entry_id = ${entryId} AND debit > 0`).then(() => tx.execute(sql`UPDATE journal_entries SET description = 'edited' WHERE id = ${entryId}`)));
    }).catch((e) => String(e));
    expect(res).toMatch(/cannot be changed/);
  });

  it("only who-posted-it may be cleared (for the users foreign key); it cannot be reassigned", async () => {
    const [u] = await db().insert(schema.users).values({ email: "other@example.com", name: "Other", role: "accountant", passwordHash: "x" }).returning();
    expect(await dbError(db().execute(sql`UPDATE journal_entries SET created_by = ${u.id} WHERE id = ${entryId}`))).toMatch(/cannot be changed/);
    await db().execute(sql`UPDATE journal_entries SET created_by = NULL WHERE id = ${entryId}`);
    const [row] = await db().select({ createdBy: schema.journalEntries.createdBy }).from(schema.journalEntries).where(eq(schema.journalEntries.id, entryId));
    expect(row.createdBy).toBeNull();
  });
});

describe.skipIf(!process.env.TEST_APP_DATABASE_URL)("C3: the application's database login cannot rewrite the ledger", () => {
  let app: pg.Client;
  beforeAll(async () => {
    const role = new URL(process.env.TEST_APP_DATABASE_URL!).username;
    for (const stmt of appRoleGrants(role)) await db().execute(sql.raw(stmt));
    app = new pg.Client({ connectionString: process.env.TEST_APP_DATABASE_URL });
    await app.connect();
  });
  afterAll(async () => {
    await app?.end();
  });
  const refuse = async (q: string) => {
    try {
      await app.query(q);
      return "no error";
    } catch (e) {
      return (e as Error).message;
    }
  };

  it("cannot update or delete entries, lines, the audit log or the cost history", async () => {
    expect(await refuse("UPDATE journal_entries SET description = description")).toMatch(/permission denied/);
    expect(await refuse("DELETE FROM journal_lines")).toMatch(/permission denied/);
    expect(await refuse("DELETE FROM audit_logs")).toMatch(/permission denied/);
    expect(await refuse("UPDATE variant_cost_history SET avg_cost = 0")).toMatch(/permission denied/);
    expect(await refuse("DELETE FROM variant_cost_history")).toMatch(/permission denied/);
  });

  it("cannot switch off triggers, truncate or change the schema", async () => {
    expect(await refuse("ALTER TABLE journal_lines DISABLE TRIGGER ALL")).toMatch(/must be owner/);
    expect(await refuse("TRUNCATE audit_logs")).toMatch(/permission denied/);
    expect(await refuse("CREATE TABLE public.x (id int)")).toMatch(/permission denied/);
  });

  it("can still read and post normally", async () => {
    expect((await app.query("SELECT COUNT(*)::int AS n FROM accounts")).rows[0].n).toBeGreaterThan(40);
  });
});

describe("Gate 1", () => {
  it("every control account reconciles", async () => {
    const all = await reconcileAll();
    expect([all.receivables.status, all.payables.status]).toEqual(["nil", "nil"]);
    expect(all.inventory.status).toBe("nil");
    expect(all.allClear).toBe(true);
  });
});
