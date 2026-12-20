/**
 * Phase 2 segregation of duties outside the ledger: requisitions are submitted before approval and never approved
 * by the requester; purchase orders are not approved by whoever created or edited them; and the database refuses
 * a self-approval on every approvable record even when the application is bypassed, without blocking records
 * approved before the rule existed.
 */
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeDb, db, schema } from "@/lib/db";
import { createPurchaseOrder, createRequisition, setPurchaseOrderStatus, setRequisitionStatus, updatePurchaseOrder } from "@/lib/services/purchasing";
import { resetDatabase } from "../helpers/db";

let buyer = "";
let editor = "";
let approver = "";
let supplierId = "";
let variantId = "";
const pgError = (p: Promise<unknown>) => p.then(() => "no error", (e: { cause?: { message?: string }; message: string }) => e.cause?.message ?? e.message);
const po = (unitCost = 40) => ({ supplierId, orderDate: "2026-12-01", lines: [{ variantId, quantity: 10, unitCost }] });

beforeAll(async () => {
  await resetDatabase();
  const mk = async (email: string, role: "operations" | "inventory_manager" | "finance_manager") => (await db().insert(schema.users).values({ email, name: email, role, passwordHash: "x" }).returning())[0].id;
  buyer = await mk("buyer@example.com", "inventory_manager");
  editor = await mk("editor@example.com", "inventory_manager");
  approver = await mk("approver@example.com", "finance_manager");
  [{ id: supplierId }] = await db().insert(schema.suppliers).values({ code: "SOD1", name: "Example Mill Sdn Bhd", paymentTermsDays: 30 }).returning();
  const [p] = await db().insert(schema.products).values({ title: "Baju Kurung", source: "erp", defaultSupplierId: supplierId }).returning();
  [{ id: variantId }] = await db().insert(schema.variants).values({ productId: p.id, title: "Sage / M", color: "Sage", size: "M", price: "199.00" }).returning();
});
afterAll(closeDb);

describe("requisitions", () => {
  it("must be submitted first, and the requester cannot approve", async () => {
    const r = await createRequisition(buyer, { lines: [{ variantId, quantity: 5 }] });
    await expect(setRequisitionStatus(r.id, approver, "approve")).rejects.toThrow(/Submit the requisition for approval first/);
    await setRequisitionStatus(r.id, buyer, "submit");
    await expect(setRequisitionStatus(r.id, buyer, "approve")).rejects.toThrow(/You raised this requisition/);
    const done = await setRequisitionStatus(r.id, approver, "approve");
    expect(done).toMatchObject({ status: "approved", approvedBy: approver });
  });
});

describe("purchase orders", () => {
  it("cannot be approved by whoever created or edited them", async () => {
    const order = await createPurchaseOrder(buyer, po());
    await updatePurchaseOrder(order.id, editor, po(42));
    await expect(setPurchaseOrderStatus(order.id, buyer, "approve")).rejects.toThrow(/You created or edited this purchase order/);
    await expect(setPurchaseOrderStatus(order.id, editor, "approve")).rejects.toThrow(/You created or edited this purchase order/);
    expect(await setPurchaseOrderStatus(order.id, approver, "approve")).toBe("approved");
    // Moving an approved order on is not an approval: the creator can mark it sent.
    expect(await setPurchaseOrderStatus(order.id, buyer, "send")).toBe("sent");
  });
});

describe("in the database", () => {
  it("refuses an approver who is the creator on purchase orders and requisitions", async () => {
    const order = await createPurchaseOrder(buyer, po());
    expect(await pgError(db().execute(sql`UPDATE purchase_orders SET approved_by = created_by, status = 'approved' WHERE id = ${order.id}`))).toMatch(/raised or prepared this purchase orders cannot approve it/);
    const r = await createRequisition(buyer, { lines: [{ variantId, quantity: 1 }] });
    expect(await pgError(db().execute(sql`UPDATE purchase_requisitions SET approved_by = requested_by, status = 'approved' WHERE id = ${r.id}`))).toMatch(/cannot approve it/);
  });

  it("refuses an employee deciding their own claim, and a recorder deciding what they recorded", async () => {
    const [cat] = await db().select().from(schema.expenseCategories).where(eq(schema.expenseCategories.name, "Rental"));
    const [emp] = await db()
      .insert(schema.employees)
      .values({ employeeNo: "E-SOD", fullName: "Example Staff", hireDate: "2026-01-01", basicSalary: "3000.00", userId: editor } as typeof schema.employees.$inferInsert)
      .returning();
    const [claim] = await db().insert(schema.expenseClaims).values({ claimNo: "CLM-SOD-1", employeeId: emp.id, expenseDate: "2026-12-01", categoryId: cat.id, description: "Taxi", amount: "20.00", createdBy: buyer }).returning();
    expect(await pgError(db().execute(sql`UPDATE expense_claims SET status = 'approved', decided_by = ${buyer}, decided_at = now() WHERE id = ${claim.id}`))).toMatch(/cannot approve it/);
    expect(await pgError(db().execute(sql`UPDATE expense_claims SET status = 'approved', decided_by = ${editor}, decided_at = now() WHERE id = ${claim.id}`))).toMatch(/cannot decide their own expense claims/);
    expect(await pgError(db().execute(sql`UPDATE expense_claims SET status = 'approved', decided_by = ${approver}, decided_at = now() WHERE id = ${claim.id}`))).toBe("no error");
  });

  it("does not block records approved before the rule: a legacy self-approved order can still be closed", async () => {
    const order = await createPurchaseOrder(buyer, po());
    // Simulate a pre-Phase 2 row by bypassing the trigger as the table owner would during a data migration.
    await db().transaction(async (tx) => {
      await tx.execute(sql`ALTER TABLE purchase_orders DISABLE TRIGGER purchase_orders_no_self_approval`);
      await tx.execute(sql`UPDATE purchase_orders SET approved_by = created_by, status = 'approved' WHERE id = ${order.id}`);
      await tx.execute(sql`ALTER TABLE purchase_orders ENABLE TRIGGER purchase_orders_no_self_approval`);
    });
    expect(await setPurchaseOrderStatus(order.id, buyer, "send")).toBe("sent");
    expect(await setPurchaseOrderStatus(order.id, buyer, "close")).toBe("closed");
  });
});
