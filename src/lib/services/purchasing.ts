/**
 * Purchasing: requisitions → purchase orders → goods receipts (with landed costs) → supplier invoices → payments.
 *
 * Ledger postings
 *   Goods receipt:     Dr 1200 Inventory (goods + landed charges)  /  Cr 2100 Goods received not invoiced
 *   Supplier invoice:  Dr each line's account (2100 for stock, expense accounts for services) incl. tax
 *                      Cr 2000 Accounts payable
 *   Supplier payment:  Dr 2000 Accounts payable  /  Cr the bank account paid from
 * Purchase tax (SST) is not recoverable in Malaysia, so it is added to the cost of each invoice line.
 *
 * Landed cost: each charge on a goods receipt (freight, duty, packaging, insurance, clearance, other) is
 * split across the receipt's lines by value, quantity or weight, to the sen, and added to the unit cost
 * that feeds the weighted-average cost of each variant.
 *
 * Shopify locations: receipts into a Shopify location need Settings → Inventory → "push" mode (the
 * receipt is pushed to Shopify), or are posted as "cost only" in mirror mode: cost, average cost and the
 * ledger are updated, and the quantity arrives when the stock is received in Shopify and synced.
 */
import { and, eq, inArray, sql } from "drizzle-orm";
import { db, schema, type Tx } from "@/lib/db";
import { ACC } from "@/lib/db/seed-data";
import { DomainError } from "@/lib/errors";
import { addDays, localDate } from "@/lib/dates";
import { allocateSen, fromSen, toSen } from "@/lib/money";
import { nextNumber } from "@/lib/sequences";
import { getSettings } from "@/lib/settings";
import { audit } from "@/lib/audit";
import { addLayer, expectShopifyChange, recordMovement, setVariantAvgCost, totalOnHand } from "./inventory";
import { pushPending } from "./inventory-ops";
import { postEntry, reverseEntry } from "./ledger";
import { PREPARING_ACTIONS, preparedBy } from "./segregation";
import { postInvoiceWithholdingTx, voidInvoiceWithholdingTx } from "./withholding-tax";
import { recordDirectVoucher } from "./voucher-records";

export class PurchasingError extends DomainError {}

const round4 = (n: number) => Math.round(n * 10000) / 10000;

/* ───────────────────────────── Requisitions ───────────────────────────── */

export type RequisitionInput = {
  neededBy?: string | null;
  note?: string | null;
  lines: { variantId: string; quantity: number; supplierId?: string | null; estimatedUnitCost?: number | null; note?: string | null }[];
};

export async function createRequisition(userId: string, input: RequisitionInput) {
  if (!input.lines.length) throw new PurchasingError("Add at least one item");
  if (input.lines.some((l) => !Number.isInteger(l.quantity) || l.quantity <= 0)) throw new PurchasingError("Quantities must be positive whole numbers");
  return db().transaction(async (tx) => {
    const requisitionNo = await nextNumber(tx, "PR");
    const [r] = await tx.insert(schema.purchaseRequisitions).values({ requisitionNo, neededBy: input.neededBy || null, note: input.note, requestedBy: userId }).returning();
    await tx.insert(schema.purchaseRequisitionLines).values(
      input.lines.map((l) => ({
        requisitionId: r.id,
        variantId: l.variantId,
        quantity: l.quantity,
        supplierId: l.supplierId || null,
        estimatedUnitCost: l.estimatedUnitCost == null ? null : l.estimatedUnitCost.toFixed(4),
        note: l.note,
      })),
    );
    await audit({ userId, action: "purchasing.requisition.create", entityType: "purchase_requisition", entityId: r.id, summary: requisitionNo }, tx);
    return r;
  });
}

async function lockRequisition(tx: Tx, id: string) {
  const [r] = await tx.select().from(schema.purchaseRequisitions).where(eq(schema.purchaseRequisitions.id, id)).for("update").limit(1);
  if (!r) throw new PurchasingError("Requisition not found");
  return r;
}

export async function setRequisitionStatus(id: string, userId: string, action: "submit" | "approve" | "reject") {
  return db().transaction(async (tx) => {
    const r = await lockRequisition(tx, id);
    // A requisition is submitted before anyone can approve it, and never approved by the person who raised it.
    const allowed: Record<typeof action, string[]> = { submit: ["draft"], approve: ["submitted"], reject: ["submitted"] };
    if (!allowed[action].includes(r.status)) {
      throw new PurchasingError(action === "approve" && r.status === "draft" ? "Submit the requisition for approval first" : `A ${r.status} requisition cannot be ${action === "submit" ? "submitted" : action + "d"}`);
    }
    if (action === "approve" && r.requestedBy === userId) throw new PurchasingError("You raised this requisition, so someone else must approve it");
    const status = action === "submit" ? "submitted" : action === "approve" ? "approved" : "rejected";
    const [u] = await tx
      .update(schema.purchaseRequisitions)
      .set({ status, ...(action === "approve" ? { approvedBy: userId, approvedAt: new Date() } : {}), updatedAt: new Date() })
      .where(eq(schema.purchaseRequisitions.id, id))
      .returning();
    await audit({ userId, action: `purchasing.requisition.${action}`, entityType: "purchase_requisition", entityId: id, summary: r.requisitionNo }, tx);
    return u;
  });
}

/** Converts an approved requisition into draft purchase orders, one per supplier. */
export async function convertRequisition(id: string, userId: string) {
  return db().transaction(async (tx) => {
    const r = await lockRequisition(tx, id);
    if (r.status !== "approved") throw new PurchasingError("Only approved requisitions can be converted to purchase orders");
    const lines = await tx
      .select({
        line: schema.purchaseRequisitionLines,
        preferred: schema.variants.preferredSupplierId,
        productSupplier: schema.products.defaultSupplierId,
        avgCost: schema.variants.avgCost,
        shopifyCost: schema.variants.shopifyUnitCost,
      })
      .from(schema.purchaseRequisitionLines)
      .innerJoin(schema.variants, eq(schema.variants.id, schema.purchaseRequisitionLines.variantId))
      .innerJoin(schema.products, eq(schema.products.id, schema.variants.productId))
      .where(eq(schema.purchaseRequisitionLines.requisitionId, id));
    const bySupplier = new Map<string, typeof lines>();
    for (const l of lines) {
      const supplierId = l.line.supplierId ?? l.preferred ?? l.productSupplier;
      if (!supplierId) throw new PurchasingError("Every line needs a supplier (on the line, the variant or the product) before converting");
      bySupplier.set(supplierId, [...(bySupplier.get(supplierId) ?? []), l]);
    }
    const created: string[] = [];
    for (const [supplierId, ls] of bySupplier) {
      const poNo = await nextNumber(tx, "PO");
      const [po] = await tx
        .insert(schema.purchaseOrders)
        .values({ poNo, supplierId, requisitionId: id, orderDate: localDate(), expectedDate: r.neededBy, createdBy: userId })
        .returning();
      await tx.insert(schema.purchaseOrderLines).values(
        ls.map((l) => ({
          purchaseOrderId: po.id,
          variantId: l.line.variantId,
          quantity: l.line.quantity,
          // The buyer confirms prices on the draft PO; the estimate (or last known cost) is only a starting point.
          unitCost: l.line.estimatedUnitCost ?? l.avgCost ?? l.shopifyCost ?? "0",
          description: l.line.note,
        })),
      );
      created.push(po.poNo);
    }
    await tx.update(schema.purchaseRequisitions).set({ status: "converted", updatedAt: new Date() }).where(eq(schema.purchaseRequisitions.id, id));
    await audit({ userId, action: "purchasing.requisition.convert", entityType: "purchase_requisition", entityId: id, summary: `${r.requisitionNo} → ${created.join(", ")}` }, tx);
    return created;
  });
}

/* ───────────────────────────── Purchase orders ───────────────────────────── */

/**
 * The rate a purchasing document is booked at. MYR documents carry 1; any other currency needs its rate
 * entered: a missing rate is refused, never assumed, because it sets every ringgit figure on the document.
 */
export function documentRate(currency: string | null | undefined, rate: number | null | undefined, Err: new (message: string) => Error = PurchasingError): number {
  const cur = currency || "MYR";
  if (cur === "MYR") {
    if (rate != null && rate !== 1) throw new Err("The exchange rate for an MYR document must be 1");
    return 1;
  }
  if (rate == null) throw new Err(`Enter the exchange rate from ${cur} to MYR (RM per 1 ${cur})`);
  if (!(rate > 0)) throw new Err("The exchange rate must be more than zero");
  return rate;
}

export type PurchaseOrderInput = {
  supplierId: string;
  orderDate: string;
  expectedDate?: string | null;
  currency?: string;
  exchangeRate?: number | null;
  note?: string | null;
  lines: { variantId: string; quantity: number; unitCost: number; description?: string | null }[];
};

function validatePoInput(input: PurchaseOrderInput) {
  if (!input.lines.length) throw new PurchasingError("Add at least one item");
  for (const l of input.lines) {
    if (!Number.isInteger(l.quantity) || l.quantity <= 0) throw new PurchasingError("Quantities must be positive whole numbers");
    if (!(l.unitCost >= 0)) throw new PurchasingError("Unit cost cannot be negative");
  }
  return documentRate(input.currency, input.exchangeRate);
}

export async function createPurchaseOrder(userId: string, input: PurchaseOrderInput) {
  const rate = validatePoInput(input);
  return db().transaction(async (tx) => {
    const poNo = await nextNumber(tx, "PO");
    const [po] = await tx
      .insert(schema.purchaseOrders)
      .values({
        poNo,
        supplierId: input.supplierId,
        orderDate: input.orderDate,
        expectedDate: input.expectedDate || null,
        currency: input.currency ?? "MYR",
        exchangeRate: String(rate),
        note: input.note,
        createdBy: userId,
      })
      .returning();
    await tx.insert(schema.purchaseOrderLines).values(input.lines.map((l) => ({ purchaseOrderId: po.id, variantId: l.variantId, quantity: l.quantity, unitCost: l.unitCost.toFixed(4), description: l.description })));
    await audit({ userId, action: "purchasing.po.create", entityType: "purchase_order", entityId: po.id, summary: poNo }, tx);
    return po;
  });
}

export async function updatePurchaseOrder(id: string, userId: string, input: PurchaseOrderInput) {
  const rate = validatePoInput(input);
  return db().transaction(async (tx) => {
    const [po] = await tx.select().from(schema.purchaseOrders).where(eq(schema.purchaseOrders.id, id)).for("update").limit(1);
    if (!po) throw new PurchasingError("Purchase order not found");
    if (po.status !== "draft") throw new PurchasingError("Only draft purchase orders can be edited");
    await tx
      .update(schema.purchaseOrders)
      .set({ supplierId: input.supplierId, orderDate: input.orderDate, expectedDate: input.expectedDate || null, currency: input.currency ?? "MYR", exchangeRate: String(rate), note: input.note, updatedAt: new Date() })
      .where(eq(schema.purchaseOrders.id, id));
    await tx.delete(schema.purchaseOrderLines).where(eq(schema.purchaseOrderLines.purchaseOrderId, id));
    await tx.insert(schema.purchaseOrderLines).values(input.lines.map((l) => ({ purchaseOrderId: id, variantId: l.variantId, quantity: l.quantity, unitCost: l.unitCost.toFixed(4), description: l.description })));
    await audit({ userId, action: "purchasing.po.update", entityType: "purchase_order", entityId: id, summary: po.poNo }, tx);
  });
}

export async function setPurchaseOrderStatus(id: string, userId: string, action: "approve" | "send" | "cancel" | "close") {
  return db().transaction(async (tx) => {
    const [po] = await tx.select().from(schema.purchaseOrders).where(eq(schema.purchaseOrders.id, id)).for("update").limit(1);
    if (!po) throw new PurchasingError("Purchase order not found");
    const lines = await tx.select().from(schema.purchaseOrderLines).where(eq(schema.purchaseOrderLines.purchaseOrderId, id));
    const received = lines.reduce((a, l) => a + l.quantityReceived, 0);
    let status: typeof po.status;
    switch (action) {
      case "approve":
        if (po.status !== "draft") throw new PurchasingError("Only draft purchase orders can be approved");
        if ((await preparedBy(tx, "purchase_order", po.id, [...PREPARING_ACTIONS.purchase_order], [po.createdBy])).has(userId)) {
          throw new PurchasingError("You created or edited this purchase order, so someone else must approve it");
        }
        if (lines.some((l) => Number(l.unitCost) <= 0)) throw new PurchasingError("Confirm a unit cost for every line before approving");
        status = "approved";
        break;
      case "send":
        if (po.status !== "approved") throw new PurchasingError("Approve the purchase order before marking it as sent");
        status = "sent";
        break;
      case "cancel":
        if (received > 0) throw new PurchasingError("Stock has been received on this order; close it instead of cancelling");
        if (["closed", "cancelled"].includes(po.status)) throw new PurchasingError("This purchase order is already closed");
        status = "cancelled";
        break;
      case "close":
        if (!["partially_received", "received", "sent", "approved"].includes(po.status)) throw new PurchasingError("Only open purchase orders can be closed");
        status = "closed";
        break;
    }
    await tx
      .update(schema.purchaseOrders)
      .set({ status, ...(action === "approve" ? { approvedBy: userId, approvedAt: new Date() } : {}), updatedAt: new Date() })
      .where(eq(schema.purchaseOrders.id, id));
    await audit({ userId, action: `purchasing.po.${action}`, entityType: "purchase_order", entityId: id, summary: po.poNo }, tx);
    return status;
  });
}

/* ───────────────────────────── Goods receipts ───────────────────────────── */

export type ChargeInput = {
  chargeType: "shipping" | "import_duty" | "packaging" | "insurance" | "customs_clearance" | "other";
  description?: string | null;
  amount: number;
  allocationMethod: "value" | "quantity" | "weight";
  supplierId?: string | null;
};

export type GoodsReceiptInput = {
  purchaseOrderId: string;
  warehouseId: string;
  receivedDate: string;
  note?: string | null;
  lines: { purchaseOrderLineId: string; quantity: number }[];
  charges: ChargeInput[];
};

export async function createGoodsReceipt(userId: string, input: GoodsReceiptInput) {
  const lines = input.lines.filter((l) => l.quantity !== 0);
  if (!lines.length) throw new PurchasingError("Enter the quantity received for at least one line");
  if (lines.some((l) => !Number.isInteger(l.quantity) || l.quantity < 0)) throw new PurchasingError("Quantities must be positive whole numbers");
  if (input.charges.some((c) => !(c.amount > 0))) throw new PurchasingError("Landed charges must be positive amounts");
  return db().transaction(async (tx) => {
    const [po] = await tx.select().from(schema.purchaseOrders).where(eq(schema.purchaseOrders.id, input.purchaseOrderId)).limit(1);
    if (!po) throw new PurchasingError("Purchase order not found");
    if (!["approved", "sent", "partially_received"].includes(po.status)) throw new PurchasingError("Stock can only be received on approved, open purchase orders");
    const poLines = await tx.select().from(schema.purchaseOrderLines).where(eq(schema.purchaseOrderLines.purchaseOrderId, po.id));
    const byId = new Map(poLines.map((l) => [l.id, l]));
    const rate = Number(po.exchangeRate);
    const grnNo = await nextNumber(tx, "GRN");
    const [grn] = await tx
      .insert(schema.goodsReceipts)
      .values({ grnNo, purchaseOrderId: po.id, warehouseId: input.warehouseId, receivedDate: input.receivedDate, note: input.note, receivedBy: userId })
      .returning();
    for (const l of lines) {
      const pl = byId.get(l.purchaseOrderLineId);
      if (!pl) throw new PurchasingError("A line does not belong to this purchase order");
      await tx.insert(schema.goodsReceiptLines).values({
        goodsReceiptId: grn.id,
        purchaseOrderLineId: pl.id,
        variantId: pl.variantId,
        quantity: l.quantity,
        unitCostMyr: round4(Number(pl.unitCost) * rate).toFixed(4),
      });
    }
    if (input.charges.length) {
      await tx.insert(schema.landedCostCharges).values(
        input.charges.map((c) => ({ goodsReceiptId: grn.id, chargeType: c.chargeType, description: c.description, amount: c.amount.toFixed(2), allocationMethod: c.allocationMethod, supplierId: c.supplierId || null })),
      );
    }
    await audit({ userId, action: "purchasing.grn.create", entityType: "goods_receipt", entityId: grn.id, summary: `${grnNo} for ${po.poNo}` }, tx);
    return grn;
  });
}

/** Splits every landed charge over the receipt lines; returns per-line totals in sen. */
export function allocateCharges(
  lines: { quantity: number; unitCostMyr: number; weightGrams: number | null }[],
  charges: { amount: number; allocationMethod: "value" | "quantity" | "weight" }[],
): number[] {
  const totals = lines.map(() => 0);
  for (const c of charges) {
    let weights: number[];
    if (c.allocationMethod === "quantity") weights = lines.map((l) => l.quantity);
    else if (c.allocationMethod === "weight" && lines.every((l) => l.weightGrams && l.weightGrams > 0)) weights = lines.map((l) => l.quantity * (l.weightGrams ?? 0));
    else if (c.allocationMethod === "weight") throw new PurchasingError("Weight allocation needs a weight on every variant received. Add weights or allocate by value or quantity.");
    else weights = lines.map((l) => l.quantity * l.unitCostMyr);
    allocateSen(toSen(c.amount), weights).forEach((s, i) => (totals[i] += s));
  }
  return totals;
}

export async function postGoodsReceipt(id: string, userId: string, opts: { costOnly?: boolean } = {}) {
  const toPush: number[] = [];
  const res = await db().transaction(async (tx) => {
    const [grn] = await tx.select().from(schema.goodsReceipts).where(eq(schema.goodsReceipts.id, id)).for("update").limit(1);
    if (!grn) throw new PurchasingError("Goods receipt not found");
    if (grn.status !== "draft") throw new PurchasingError("This goods receipt is already posted");
    const [po] = await tx.select().from(schema.purchaseOrders).where(eq(schema.purchaseOrders.id, grn.purchaseOrderId)).for("update").limit(1);
    const [wh] = await tx.select().from(schema.warehouses).where(eq(schema.warehouses.id, grn.warehouseId)).limit(1);
    if (!wh?.isActive) throw new PurchasingError("The receiving warehouse is missing or inactive");
    let push = false;
    let costOnly = false;
    if (wh.type === "shopify_location") {
      const { shopifyStockMode } = await getSettings("inventory", tx);
      if (shopifyStockMode === "push") push = true;
      else if (opts.costOnly) costOnly = true;
      else
        throw new PurchasingError(
          `${wh.name} mirrors Shopify. Post this receipt as "cost only" (then receive the units in Shopify), receive into an ERP warehouse, or switch Settings → Inventory to push mode.`,
        );
    }
    const lines = await tx
      .select({ l: schema.goodsReceiptLines, weight: schema.variants.weightGrams, poLine: schema.purchaseOrderLines })
      .from(schema.goodsReceiptLines)
      .innerJoin(schema.variants, eq(schema.variants.id, schema.goodsReceiptLines.variantId))
      .innerJoin(schema.purchaseOrderLines, eq(schema.purchaseOrderLines.id, schema.goodsReceiptLines.purchaseOrderLineId))
      .where(eq(schema.goodsReceiptLines.goodsReceiptId, id));
    for (const { l, poLine } of lines) {
      if (poLine.quantityReceived + l.quantity > poLine.quantity) {
        throw new PurchasingError(`Receiving ${l.quantity} would exceed the ordered quantity (${poLine.quantity}, already received ${poLine.quantityReceived}). Amend the PO first.`);
      }
    }
    const charges = await tx.select().from(schema.landedCostCharges).where(eq(schema.landedCostCharges.goodsReceiptId, id));
    const chargeSen = allocateCharges(
      lines.map(({ l, weight }) => ({ quantity: l.quantity, unitCostMyr: Number(l.unitCostMyr), weightGrams: weight })),
      charges.map((c) => ({ amount: Number(c.amount), allocationMethod: c.allocationMethod })),
    );

    let inventorySen = 0;
    const when = new Date(`${grn.receivedDate}T12:00:00+08:00`);
    for (let i = 0; i < lines.length; i++) {
      const { l } = lines[i];
      if (l.quantity <= 0) continue;
      const goodsSen = Math.round(Number(l.unitCostMyr) * 100 * l.quantity);
      const landedPerUnit = chargeSen[i] / 100 / l.quantity;
      const unitLanded = round4(Number(l.unitCostMyr) + landedPerUnit);
      inventorySen += goodsSen + chargeSen[i];
      await tx.update(schema.goodsReceiptLines).set({ landedCostPerUnit: round4(landedPerUnit).toFixed(4) }).where(eq(schema.goodsReceiptLines.id, l.id));

      // Weighted-average cost includes this receipt; FIFO layer for ageing.
      const onHandBefore = Math.max(0, await totalOnHand(tx, l.variantId));
      const [v] = await tx.select({ avg: schema.variants.avgCost, shop: schema.variants.shopifyUnitCost }).from(schema.variants).where(eq(schema.variants.id, l.variantId));
      const base = v.avg != null ? Number(v.avg) : v.shop != null ? Number(v.shop) : unitLanded;
      const newAvg = (onHandBefore * base + l.quantity * unitLanded) / (onHandBefore + l.quantity);
      await setVariantAvgCost(tx, l.variantId, newAvg, when);
      if (!costOnly) {
        await addLayer(tx, { variantId: l.variantId, quantity: l.quantity, unitCost: unitLanded, receivedAt: when, sourceType: "grn", sourceId: grn.id });
        const mv = await recordMovement(tx, {
          variantId: l.variantId,
          warehouseId: grn.warehouseId,
          type: "purchase_receipt",
          quantity: l.quantity,
          unitCost: unitLanded,
          date: when,
          referenceType: "grn",
          referenceId: grn.id,
          referenceNo: grn.grnNo,
          note: `Received on ${po.poNo}`,
          userId,
          pushPending: push,
          idempotencyKey: `grn:${l.id}`,
        });
        if (mv && push) toPush.push(mv.id);
      } else {
        await expectShopifyChange(tx, { variantId: l.variantId, warehouseId: grn.warehouseId, quantity: l.quantity, unitCost: unitLanded, sourceType: "grn", sourceId: grn.id, referenceNo: grn.grnNo });
      }
      await tx
        .update(schema.purchaseOrderLines)
        .set({ quantityReceived: sql`${schema.purchaseOrderLines.quantityReceived} + ${l.quantity}` })
        .where(eq(schema.purchaseOrderLines.id, l.purchaseOrderLineId));
    }
    if (inventorySen > 0) {
      await postEntry(tx, {
        date: grn.receivedDate,
        description: `Goods received ${grn.grnNo} (${po.poNo})${costOnly ? " — cost only, units received in Shopify" : ""}`,
        sourceType: "goods_receipt",
        sourceId: grn.id,
        lines: [
          { account: ACC.inventory, debit: inventorySen },
          { account: ACC.grni, credit: inventorySen, supplierId: po.supplierId },
        ],
        userId,
      });
    }
    const after = await tx.select().from(schema.purchaseOrderLines).where(eq(schema.purchaseOrderLines.purchaseOrderId, po.id));
    const complete = after.every((x) => x.quantityReceived >= x.quantity);
    await tx.update(schema.purchaseOrders).set({ status: complete ? "received" : "partially_received", updatedAt: new Date() }).where(eq(schema.purchaseOrders.id, po.id));
    await tx
      .update(schema.goodsReceipts)
      .set({ status: "posted", postedAt: new Date(), note: costOnly ? [grn.note, "Cost only: units are received in Shopify"].filter(Boolean).join(" · ") : grn.note })
      .where(eq(schema.goodsReceipts.id, id));
    await audit({ userId, action: "purchasing.grn.post", entityType: "goods_receipt", entityId: id, summary: `${grn.grnNo} value RM ${fromSen(inventorySen)}${costOnly ? " (cost only)" : ""}` }, tx);
    return { inventoryValue: inventorySen / 100, costOnly };
  });
  if (toPush.length) await pushPending(toPush);
  return res;
}

export async function cancelGoodsReceipt(id: string, userId: string) {
  return db().transaction(async (tx) => {
    const [grn] = await tx.select().from(schema.goodsReceipts).where(eq(schema.goodsReceipts.id, id)).for("update").limit(1);
    if (!grn) throw new PurchasingError("Goods receipt not found");
    if (grn.status !== "draft") throw new PurchasingError("Posted receipts cannot be cancelled. Return the stock with a negative adjustment and a supplier credit note.");
    await tx.update(schema.goodsReceipts).set({ status: "cancelled" }).where(eq(schema.goodsReceipts.id, id));
    await audit({ userId, action: "purchasing.grn.cancel", entityType: "goods_receipt", entityId: id, summary: grn.grnNo }, tx);
  });
}

/* ───────────────────────────── Supplier invoices ───────────────────────────── */

export type SupplierInvoiceInput = {
  supplierId: string;
  supplierInvoiceNo: string;
  purchaseOrderId?: string | null;
  goodsReceiptId?: string | null;
  invoiceDate: string;
  dueDate?: string | null;
  currency?: string;
  exchangeRate?: number | null;
  note?: string | null;
  lines: { description: string; accountCode: string; quantity: number; unitPrice: number; taxAmount?: number; taxCode?: string | null }[];
};

/** Suggested invoice lines for a goods receipt: goods value per line against 2100 (GRNI). */
export async function invoiceLinesFromReceipt(goodsReceiptId: string) {
  const rows = await db()
    .select({ l: schema.goodsReceiptLines, product: schema.products.title, variant: schema.variants.title, poLine: schema.purchaseOrderLines })
    .from(schema.goodsReceiptLines)
    .innerJoin(schema.variants, eq(schema.variants.id, schema.goodsReceiptLines.variantId))
    .innerJoin(schema.products, eq(schema.products.id, schema.variants.productId))
    .innerJoin(schema.purchaseOrderLines, eq(schema.purchaseOrderLines.id, schema.goodsReceiptLines.purchaseOrderLineId))
    .where(eq(schema.goodsReceiptLines.goodsReceiptId, goodsReceiptId));
  return rows.map((r) => ({ description: `${r.product} — ${r.variant}`, accountCode: ACC.grni, quantity: r.l.quantity, unitPrice: Number(r.poLine.unitCost), taxAmount: 0 }));
}

/** Control accounts a supplier invoice line may not use: stock arrives through goods receipts (2100). */
const INVOICE_BLOCKED_ACCOUNTS = new Map<string, string>([
  [ACC.receivable, "is the customer receivables control account"],
  [ACC.inventory, "is posted only by stock documents; receive the goods and invoice them against 2100"],
  [ACC.payable, "is the payable itself and is credited automatically"],
]);

export async function createSupplierInvoice(userId: string, input: SupplierInvoiceInput) {
  return db().transaction((tx) => createSupplierInvoiceTx(tx, userId, input));
}

export async function createSupplierInvoiceTx(tx: Tx, userId: string, input: SupplierInvoiceInput) {
  if (!input.lines.length) throw new PurchasingError("Add at least one line");
  if (!input.supplierInvoiceNo.trim()) throw new PurchasingError("Enter the supplier's invoice number");
  const rate = documentRate(input.currency, input.exchangeRate);
  for (const l of input.lines) {
    const why = INVOICE_BLOCKED_ACCOUNTS.get(l.accountCode);
    if (why) throw new PurchasingError(`Account ${l.accountCode} ${why}`);
  }
  {
    const [supplier] = await tx.select().from(schema.suppliers).where(eq(schema.suppliers.id, input.supplierId)).limit(1);
    if (!supplier) throw new PurchasingError("Supplier not found");
    const [dup] = await tx
      .select({ internalNo: schema.supplierInvoices.internalNo })
      .from(schema.supplierInvoices)
      .where(and(eq(schema.supplierInvoices.supplierId, input.supplierId), eq(schema.supplierInvoices.supplierInvoiceNo, input.supplierInvoiceNo.trim())))
      .limit(1);
    if (dup) throw new PurchasingError(`Invoice ${input.supplierInvoiceNo.trim()} from ${supplier.name} is already recorded as ${dup.internalNo}`);
    const accountRows = await tx.select({ id: schema.accounts.id, code: schema.accounts.code, type: schema.accounts.type }).from(schema.accounts).where(inArray(schema.accounts.code, [...new Set(input.lines.map((l) => l.accountCode))]));
    const accountByCode = new Map(accountRows.map((a) => [a.code, a]));
    const accumulated = await tx
      .select({ code: schema.accounts.code })
      .from(schema.assetCategories)
      .innerJoin(schema.accounts, eq(schema.accounts.id, schema.assetCategories.accumulatedAccountId));
    const blockedAccumulated = input.lines.find((l) => accumulated.some((a) => a.code === l.accountCode));
    if (blockedAccumulated) throw new PurchasingError(`Account ${blockedAccumulated.accountCode} holds accumulated depreciation, which changes only through depreciation runs and disposals`);
    let subtotalSen = 0;
    let taxSen = 0;
    const lineValues = input.lines.map((l) => {
      const acc = accountByCode.get(l.accountCode);
      if (!acc) throw new PurchasingError(`Account ${l.accountCode} does not exist`);
      if (["income", "equity"].includes(acc.type)) throw new PurchasingError(`Account ${l.accountCode} cannot be used on a supplier invoice`);
      if (!(l.quantity > 0) || !(l.unitPrice >= 0)) throw new PurchasingError("Quantity must be positive and price cannot be negative");
      const amountSen = Math.round(l.quantity * l.unitPrice * 100);
      subtotalSen += amountSen;
      taxSen += toSen(l.taxAmount ?? 0);
      return { accountId: acc.id, description: l.description, quantity: String(l.quantity), unitPrice: l.unitPrice.toFixed(4), amount: fromSen(amountSen), taxCode: l.taxCode ?? null, taxSen: toSen(l.taxAmount ?? 0) };
    });
    const totalSen = subtotalSen + taxSen;
    const internalNo = await nextNumber(tx, "SI");
    const [inv] = await tx
      .insert(schema.supplierInvoices)
      .values({
        internalNo,
        supplierInvoiceNo: input.supplierInvoiceNo.trim(),
        supplierId: input.supplierId,
        purchaseOrderId: input.purchaseOrderId || null,
        goodsReceiptId: input.goodsReceiptId || null,
        invoiceDate: input.invoiceDate,
        dueDate: input.dueDate || addDays(input.invoiceDate, supplier.paymentTermsDays),
        currency: input.currency ?? supplier.currency,
        exchangeRate: String(rate),
        subtotal: fromSen(subtotalSen),
        taxAmount: fromSen(taxSen),
        total: fromSen(totalSen),
        totalMyr: fromSen(Math.round(totalSen * rate)),
        note: input.note,
        createdBy: userId,
      })
      .returning();
    await tx.insert(schema.supplierInvoiceLines).values(lineValues.map(({ taxSen: _t, ...v }) => ({ ...v, supplierInvoiceId: inv.id })));
    await audit({ userId, action: "purchasing.invoice.create", entityType: "supplier_invoice", entityId: inv.id, summary: `${internalNo} (${input.supplierInvoiceNo})` }, tx);
    return inv;
  }
}

export async function postSupplierInvoice(id: string, userId: string) {
  return db().transaction((tx) => postSupplierInvoiceTx(tx, id, userId));
}

export async function postSupplierInvoiceTx(tx: Tx, id: string, userId: string) {
  {
    const [inv] = await tx.select().from(schema.supplierInvoices).where(eq(schema.supplierInvoices.id, id)).for("update").limit(1);
    if (!inv) throw new PurchasingError("Supplier invoice not found");
    if (inv.status !== "draft") throw new PurchasingError("This invoice is already posted");
    const lines = await tx
      .select({ l: schema.supplierInvoiceLines, code: schema.accounts.code })
      .from(schema.supplierInvoiceLines)
      .innerJoin(schema.accounts, eq(schema.accounts.id, schema.supplierInvoiceLines.accountId))
      .where(eq(schema.supplierInvoiceLines.supplierInvoiceId, id))
      .orderBy(schema.supplierInvoiceLines.id);
    const totalMyrSen = toSen(inv.totalMyr);
    const myrParts = invoiceLineMyr(inv, lines.map((x) => x.l));
    await postEntry(tx, {
      date: inv.invoiceDate,
      description: `Supplier invoice ${inv.supplierInvoiceNo} (${inv.internalNo})`,
      sourceType: "supplier_invoice",
      sourceId: inv.id,
      lines: [
        ...lines.map((x, i) => ({ account: x.code, debit: myrParts[i], description: x.l.description, supplierId: inv.supplierId, taxCode: x.l.taxCode })),
        { account: ACC.payable, credit: totalMyrSen, supplierId: inv.supplierId },
      ],
      userId,
    });
    // Withholding tax is deducted when the amount is credited to the supplier, i.e. now.
    const withheldSen = await postInvoiceWithholdingTx(tx, inv, userId);
    await tx
      .update(schema.supplierInvoices)
      .set({ status: "posted", amountPaidMyr: fromSen(withheldSen), withheldMyr: fromSen(withheldSen), updatedAt: new Date() })
      .where(eq(schema.supplierInvoices.id, id));
    await audit({ userId, action: "purchasing.invoice.post", entityType: "supplier_invoice", entityId: id, summary: `${inv.internalNo} RM ${inv.totalMyr}${withheldSen ? ` (RM ${fromSen(withheldSen)} withholding tax)` : ""}` }, tx);
  }
}

/**
 * Ringgit posted for each line of a supplier invoice, in line order and in sen. Non-recoverable purchase tax is
 * spread over the lines by amount and rounding is absorbed, so the lines add up to the invoice's ringgit total
 * exactly. The fixed-asset register uses the same figures for assets capitalised from invoice lines.
 */
export function invoiceLineMyr(inv: { totalMyr: string; taxAmount: string; exchangeRate: string }, lines: { amount: string }[]): number[] {
  const rate = Number(inv.exchangeRate);
  const grossSen = lines.map((l) => toSen(l.amount));
  const taxShare = allocateSen(toSen(inv.taxAmount), grossSen);
  return allocateSen(toSen(inv.totalMyr), grossSen.map((g, i) => (g + taxShare[i]) * rate));
}

export async function voidSupplierInvoice(id: string, userId: string, reason: string) {
  return db().transaction(async (tx) => {
    const [exp] = await tx.select({ expenseNo: schema.expenses.expenseNo }).from(schema.expenses).where(eq(schema.expenses.supplierInvoiceId, id)).limit(1);
    if (exp) throw new PurchasingError(`This invoice was recorded from expense ${exp.expenseNo}; void the expense instead so both stay in step`);
    await voidSupplierInvoiceTx(tx, id, userId, reason);
  });
}

/** Voids a supplier invoice and reverses its ledger entry (if it has one). Refused once payments are allocated. */
export async function voidSupplierInvoiceTx(tx: Tx, id: string, userId: string, reason: string) {
  {
    const [inv] = await tx.select().from(schema.supplierInvoices).where(eq(schema.supplierInvoices.id, id)).for("update").limit(1);
    if (!inv) throw new PurchasingError("Supplier invoice not found");
    if (toSen(inv.amountPaidMyr) - toSen(inv.withheldMyr) > 0) throw new PurchasingError("This invoice has payments allocated; it cannot be voided");
    if (inv.status === "void") throw new PurchasingError("Already void");
    const [asset] = await tx
      .select({ assetNo: schema.fixedAssets.assetNo })
      .from(schema.fixedAssets)
      .innerJoin(schema.supplierInvoiceLines, eq(schema.supplierInvoiceLines.id, schema.fixedAssets.supplierInvoiceLineId))
      .where(and(eq(schema.supplierInvoiceLines.supplierInvoiceId, inv.id), sql`${schema.fixedAssets.status} <> 'cancelled'`))
      .limit(1);
    if (asset) throw new PurchasingError(`A line of this invoice is fixed asset ${asset.assetNo}; cancel or dispose of the asset first`);
    if (inv.status !== "draft") {
      const [je] = await tx
        .select({ id: schema.journalEntries.id })
        .from(schema.journalEntries)
        .where(and(eq(schema.journalEntries.sourceType, "supplier_invoice"), eq(schema.journalEntries.sourceId, inv.id), eq(schema.journalEntries.sourceEvent, "main")))
        .limit(1);
      if (je) await reverseEntry(tx, je.id, localDate(), userId, reason || "Supplier invoice voided");
      await voidInvoiceWithholdingTx(tx, inv, userId, localDate(), reason || "Supplier invoice voided");
    }
    await tx.update(schema.supplierInvoices).set({ status: "void", note: [inv.note, `Void: ${reason}`].filter(Boolean).join(" · "), updatedAt: new Date() }).where(eq(schema.supplierInvoices.id, id));
    // A draft waiting for approval to post has nothing left to approve.
    await tx
      .update(schema.approvalRequests)
      .set({ status: "cancelled", decidedBy: userId, decidedAt: new Date(), decisionNote: `Invoice voided: ${reason}` })
      .where(and(eq(schema.approvalRequests.documentType, "supplier_invoice"), eq(schema.approvalRequests.documentId, id), eq(schema.approvalRequests.status, "pending")));
    await audit({ userId, action: "purchasing.invoice.void", entityType: "supplier_invoice", entityId: id, summary: `${inv.internalNo}: ${reason}` }, tx);
  }
}

/* ───────────────────────────── Supplier payments ───────────────────────────── */

export type SupplierPaymentInput = {
  supplierId: string;
  paymentDate: string;
  bankAccountId: string;
  amount: number;
  reference?: string | null;
  note?: string | null;
  allocations: Allocation[];
};

export async function createSupplierPayment(userId: string, input: SupplierPaymentInput) {
  return db().transaction((tx) => createSupplierPaymentTx(tx, userId, input));
}

export async function createSupplierPaymentTx(tx: Tx, userId: string, input: SupplierPaymentInput, opts: { voucher?: boolean } = {}) {
  const amountSen = toSen(input.amount);
  if (amountSen <= 0) throw new PurchasingError("Enter the amount paid");
  const allocSen = input.allocations.reduce((a, x) => a + toSen(x.amount), 0);
  if (allocSen > amountSen) throw new PurchasingError("Allocations exceed the payment amount");
  {
    const [bank] = await tx
      .select({ id: schema.bankAccounts.id, code: schema.accounts.code, name: schema.bankAccounts.name })
      .from(schema.bankAccounts)
      .innerJoin(schema.accounts, eq(schema.accounts.id, schema.bankAccounts.accountId))
      .where(eq(schema.bankAccounts.id, input.bankAccountId))
      .limit(1);
    if (!bank) throw new PurchasingError("Bank account not found");
    const plans = await planAllocations(tx, input.supplierId, input.allocations);
    const paymentNo = await nextNumber(tx, "PAY");
    const [pay] = await tx
      .insert(schema.supplierPayments)
      .values({ paymentNo, supplierId: input.supplierId, paymentDate: input.paymentDate, bankAccountId: input.bankAccountId, amountMyr: fromSen(amountSen), reference: input.reference, note: input.note, createdBy: userId })
      .returning();
    const je = await postEntry(tx, {
      date: input.paymentDate,
      description: `Supplier payment ${paymentNo}${input.reference ? ` (${input.reference})` : ""}`,
      sourceType: "supplier_payment",
      sourceId: pay.id,
      lines: [
        { account: ACC.payable, debit: amountSen, supplierId: input.supplierId },
        { account: bank.code, credit: amountSen, supplierId: input.supplierId },
      ],
      userId,
    });
    await applyAllocations(tx, pay, plans, input.paymentDate, userId);
    if (opts.voucher !== false) {
      const [sup] = await tx
        .select({ name: schema.suppliers.name, bankName: schema.suppliers.bankName, accountName: schema.suppliers.bankAccountName, accountNo: schema.suppliers.bankAccountNo })
        .from(schema.suppliers)
        .where(eq(schema.suppliers.id, input.supplierId))
        .limit(1);
      await recordDirectVoucher(tx, {
        kind: "supplier",
        payee: sup?.name ?? "Supplier",
        supplierId: input.supplierId,
        description: `Supplier payment ${paymentNo}${plans.length ? `: ${plans.map((p) => p.label).join(", ")}` : ""}`,
        amountSen,
        bankAccountId: input.bankAccountId,
        paidDate: input.paymentDate,
        bankReference: input.reference ?? null,
        journalEntryId: je?.id ?? null,
        sourceType: "supplier_payment",
        sourceId: pay.id,
        userId,
        payeeBank: sup ? { bankName: sup.bankName, accountName: sup.accountName, accountNo: sup.accountNo } : null,
      });
    }
    await audit({ userId, action: "purchasing.payment.create", entityType: "supplier_payment", entityId: pay.id, summary: `${paymentNo} RM ${fromSen(amountSen)} from ${bank.name}` }, tx);
    return pay;
  }
}

export type Allocation = {
  supplierInvoiceId: string;
  /** Ringgit applied to the invoice. */
  amount: number;
  /**
   * Foreign-currency invoices only: this payment settles the invoice in full. The gap between the ringgit
   * outstanding and the ringgit paid is posted as a realised exchange gain or loss.
   */
  settle?: boolean;
};
type AllocationPlan = { supplierInvoiceId: string; amountSen: number; fxSen: number; label: string };

/** An exchange difference above this share of the ringgit outstanding is refused as a likely keying error. */
const MAX_FX_SHARE = 0.2;

/** Locks each invoice and checks it belongs to the supplier, is open, and can take the amount. */
async function planAllocations(tx: Tx, supplierId: string, allocations: Allocation[]): Promise<AllocationPlan[]> {
  const ids = allocations.map((a) => a.supplierInvoiceId);
  if (new Set(ids).size !== ids.length) throw new PurchasingError("An invoice appears more than once in the allocations");
  const plans: AllocationPlan[] = [];
  for (const a of allocations) {
    const amountSen = toSen(a.amount);
    if (amountSen < 0) throw new PurchasingError("An allocation cannot be negative");
    const [inv] = await tx.select().from(schema.supplierInvoices).where(eq(schema.supplierInvoices.id, a.supplierInvoiceId)).for("update").limit(1);
    if (!inv || inv.supplierId !== supplierId) throw new PurchasingError("An allocated invoice does not belong to this supplier");
    if (!["posted", "partially_paid"].includes(inv.status)) throw new PurchasingError(`Invoice ${inv.supplierInvoiceNo} is not open for payment`);
    const outstanding = toSen(inv.totalMyr) - toSen(inv.amountPaidMyr);
    if (a.settle) {
      if (inv.currency === "MYR") throw new PurchasingError(`Invoice ${inv.supplierInvoiceNo} is in ringgit, so it has no exchange difference to settle`);
      if (amountSen <= 0) throw new PurchasingError(`Enter the ringgit paid to settle ${inv.supplierInvoiceNo}`);
      const fxSen = outstanding - amountSen;
      if (Math.abs(fxSen) > outstanding * MAX_FX_SHARE) {
        throw new PurchasingError(`RM ${fromSen(amountSen)} against RM ${fromSen(outstanding)} outstanding on ${inv.supplierInvoiceNo} is more than a ${MAX_FX_SHARE * 100}% exchange difference; check the amount, or allocate part and leave the rest open`);
      }
      plans.push({ supplierInvoiceId: inv.id, amountSen, fxSen, label: inv.supplierInvoiceNo });
    } else {
      if (amountSen > outstanding) throw new PurchasingError(`RM ${a.amount.toFixed(2)} is more than the RM ${fromSen(outstanding)} outstanding on ${inv.supplierInvoiceNo}`);
      plans.push({ supplierInvoiceId: inv.id, amountSen, fxSen: 0, label: inv.supplierInvoiceNo });
    }
  }
  return plans.filter((p) => p.amountSen > 0);
}

async function applyAllocations(tx: Tx, pay: { id: string; paymentNo: string; supplierId: string }, plans: AllocationPlan[], date: string, userId: string) {
  for (const p of plans) {
    const [row] = await tx
      .insert(schema.supplierPaymentAllocations)
      .values({ paymentId: pay.id, supplierInvoiceId: p.supplierInvoiceId, amountMyr: fromSen(p.amountSen), fxDifferenceMyr: fromSen(p.fxSen) })
      .returning({ id: schema.supplierPaymentAllocations.id });
    const [inv] = await tx
      .update(schema.supplierInvoices)
      .set({ amountPaidMyr: sql`${schema.supplierInvoices.amountPaidMyr} + ${fromSen(p.amountSen + p.fxSen)}::numeric`, updatedAt: new Date() })
      .where(eq(schema.supplierInvoices.id, p.supplierInvoiceId))
      .returning();
    const paid = toSen(inv.amountPaidMyr) >= toSen(inv.totalMyr);
    await tx.update(schema.supplierInvoices).set({ status: paid ? "paid" : "partially_paid" }).where(eq(schema.supplierInvoices.id, inv.id));
    if (p.fxSen !== 0) {
      const gain = p.fxSen > 0;
      const fx = Math.abs(p.fxSen);
      await postEntry(tx, {
        date,
        description: `Realised exchange ${gain ? "gain" : "loss"} settling ${p.label} (${pay.paymentNo})`,
        sourceType: "supplier_payment",
        sourceId: pay.id,
        sourceEvent: `fx:${row.id}`,
        lines: gain
          ? [{ account: ACC.payable, debit: fx, supplierId: pay.supplierId }, { account: ACC.fxRealised, credit: fx }]
          : [{ account: ACC.fxRealised, debit: fx }, { account: ACC.payable, credit: fx, supplierId: pay.supplierId }],
        userId,
        shiftIfLocked: true,
      });
    }
  }
}

/**
 * Applies the unallocated part of an earlier payment (an advance, or a payment recorded before its invoice)
 * to the supplier's open invoices. The payment already debited 2000 in full, so this changes only the
 * subledger: no ledger entry is posted, and the AP total is the same before and after.
 */
export async function allocateSupplierPayment(userId: string, paymentId: string, allocations: Allocation[]) {
  const wanted = allocations.filter((a) => toSen(a.amount) > 0);
  if (!wanted.length) throw new PurchasingError("Enter an amount against at least one invoice");
  return db().transaction(async (tx) => {
    const [pay] = await tx.select().from(schema.supplierPayments).where(eq(schema.supplierPayments.id, paymentId)).for("update").limit(1);
    if (!pay) throw new PurchasingError("Supplier payment not found");
    if (pay.status === "void") throw new PurchasingError(`${pay.paymentNo} is void`);
    const [{ allocated }] = (
      await tx.execute(sql`SELECT COALESCE(SUM(amount_myr), 0) AS allocated FROM supplier_payment_allocations WHERE payment_id = ${paymentId}`)
    ).rows as { allocated: string }[];
    const freeSen = toSen(pay.amountMyr) - toSen(allocated);
    const askSen = wanted.reduce((a, x) => a + toSen(x.amount), 0);
    if (askSen > freeSen) throw new PurchasingError(`Only RM ${fromSen(freeSen)} of ${pay.paymentNo} is unallocated`);
    const plans = await planAllocations(tx, pay.supplierId, wanted);
    await applyAllocations(tx, pay, plans, localDate(), userId);
    await audit({ userId, action: "purchasing.payment.allocate", entityType: "supplier_payment", entityId: pay.id, summary: `${pay.paymentNo}: RM ${fromSen(askSen)} allocated` }, tx);
    return { paymentNo: pay.paymentNo, allocated: fromSen(askSen), remaining: fromSen(freeSen - askSen) };
  });
}

/**
 * Voids a payment recorded in error (wrong supplier, amount or bank, or a transfer that never went out). Its entry
 * and any exchange difference it settled are reversed, and the invoices it paid are open again. A payment matched
 * to a bank statement line has left the bank, so it is refused: record the supplier's refund instead.
 */
export async function voidSupplierPayment(userId: string, paymentId: string, reason: string) {
  return db().transaction((tx) => voidSupplierPaymentTx(tx, userId, paymentId, reason));
}

export async function voidSupplierPaymentTx(tx: Tx, userId: string, paymentId: string, reason: string) {
  if (!reason?.trim()) throw new PurchasingError("Give a reason for voiding the payment");
  {
    const [pay] = await tx.select().from(schema.supplierPayments).where(eq(schema.supplierPayments.id, paymentId)).for("update").limit(1);
    if (!pay) throw new PurchasingError("Supplier payment not found");
    if (pay.status === "void") throw new PurchasingError(`${pay.paymentNo} is already void`);
    const entries = await tx
      .select({ id: schema.journalEntries.id, event: schema.journalEntries.sourceEvent })
      .from(schema.journalEntries)
      .where(and(eq(schema.journalEntries.sourceType, "supplier_payment"), eq(schema.journalEntries.sourceId, pay.id), eq(schema.journalEntries.status, "posted")));
    const main = entries.filter((e) => (e.event === "main" || e.event.startsWith("fx:")) && !e.event.endsWith(":reversal"));
    if (main.length) {
      const matched = await tx.execute<{ id: string }>(sql`
        SELECT s.id FROM bank_statement_lines s JOIN journal_lines l ON l.id = s.matched_journal_line_id
        WHERE l.journal_entry_id IN (${sql.join(main.map((e) => sql`${e.id}`), sql`, `)}) LIMIT 1`);
      if (matched.rows.length) throw new PurchasingError(`${pay.paymentNo} is matched to a bank statement line, so the money has left the bank. Unmatch it first if the match is wrong, or record the supplier's refund instead.`);
    }
    const allocations = await tx.select().from(schema.supplierPaymentAllocations).where(eq(schema.supplierPaymentAllocations.paymentId, pay.id));
    for (const a of allocations) {
      const [inv] = await tx.select().from(schema.supplierInvoices).where(eq(schema.supplierInvoices.id, a.supplierInvoiceId)).for("update").limit(1);
      const paidSen = toSen(inv.amountPaidMyr) - toSen(a.amountMyr) - toSen(a.fxDifferenceMyr);
      await tx
        .update(schema.supplierInvoices)
        .set({ amountPaidMyr: fromSen(paidSen), status: paidSen <= toSen(inv.withheldMyr) ? "posted" : paidSen >= toSen(inv.totalMyr) ? "paid" : "partially_paid", updatedAt: new Date() })
        .where(eq(schema.supplierInvoices.id, inv.id));
    }
    const today = localDate();
    for (const e of main) await reverseEntry(tx, e.id, today < pay.paymentDate ? pay.paymentDate : today, userId, `Payment ${pay.paymentNo} voided: ${reason.trim()}`);
    await tx.update(schema.supplierPayments).set({ status: "void", voidedAt: new Date(), voidedBy: userId, voidReason: reason.trim() }).where(eq(schema.supplierPayments.id, pay.id));
    await audit({ userId, action: "purchasing.payment.void", entityType: "supplier_payment", entityId: pay.id, summary: `${pay.paymentNo} RM ${pay.amountMyr}: ${reason.trim()}` }, tx);
    return { paymentNo: pay.paymentNo, invoicesReopened: allocations.length };
  }
}

/* ───────────────────────────── Supplier performance ───────────────────────────── */

/**
 * Per supplier: spend (posted invoices, MYR), open payables, purchase orders, fill rate (units received ÷
 * ordered on closed/received orders), on-time rate (receipts on or before the PO's expected date) and
 * average lead time (order date → first receipt).
 */
export async function supplierPerformance(supplierId?: string) {
  const rows = (
    await db().execute(sql`
      WITH po AS (
        SELECT p.*, (SELECT MIN(g.received_date) FROM goods_receipts g WHERE g.purchase_order_id = p.id AND g.status = 'posted') AS first_receipt
        FROM purchase_orders p WHERE p.status <> 'cancelled' AND p.status <> 'draft'
      ),
      lines AS (
        SELECT p.supplier_id, SUM(l.quantity) AS ordered, SUM(l.quantity_received) AS received
        FROM purchase_order_lines l JOIN po p ON p.id = l.purchase_order_id
        WHERE p.status IN ('received', 'closed')
        GROUP BY p.supplier_id
      )
      SELECT s.id, s.code, s.name,
             (SELECT COUNT(*) FROM po WHERE po.supplier_id = s.id)::int AS orders,
             COALESCE((SELECT SUM(total_myr) FROM supplier_invoices i WHERE i.supplier_id = s.id AND i.status IN ('posted', 'partially_paid', 'paid')), 0) AS spend,
             COALESCE((SELECT SUM(total_myr - amount_paid_myr) FROM supplier_invoices i WHERE i.supplier_id = s.id AND i.status IN ('posted', 'partially_paid')), 0) AS open_payables,
             COALESCE((SELECT SUM(total_myr - amount_paid_myr) FROM supplier_invoices i WHERE i.supplier_id = s.id AND i.status IN ('posted', 'partially_paid') AND i.due_date < CURRENT_DATE), 0) AS overdue,
             (SELECT AVG(first_receipt - order_date) FROM po WHERE po.supplier_id = s.id AND first_receipt IS NOT NULL) AS avg_lead_days,
             (SELECT COUNT(*) FILTER (WHERE first_receipt <= expected_date)::float / NULLIF(COUNT(*) FILTER (WHERE first_receipt IS NOT NULL AND expected_date IS NOT NULL), 0)
                FROM po WHERE po.supplier_id = s.id) AS on_time_rate,
             (SELECT received::float / NULLIF(ordered, 0) FROM lines WHERE lines.supplier_id = s.id) AS fill_rate
      FROM suppliers s
      WHERE ${supplierId ? sql`s.id = ${supplierId}` : sql`true`}
      ORDER BY spend DESC, s.name
    `)
  ).rows as Record<string, string | number | null>[];
  return rows.map((r) => ({
    id: r.id as string,
    code: r.code as string,
    name: r.name as string,
    orders: Number(r.orders),
    spend: Number(r.spend),
    openPayables: Number(r.open_payables),
    overdue: Number(r.overdue),
    avgLeadDays: r.avg_lead_days === null ? null : Math.round(Number(r.avg_lead_days)),
    onTimeRate: r.on_time_rate === null ? null : Number(r.on_time_rate),
    fillRate: r.fill_rate === null ? null : Number(r.fill_rate),
  }));
}

/** Accounts payable ageing by supplier (posted, unpaid invoices, MYR) as at today. */
export async function payablesAgeing() {
  const rows = (
    await db().execute(sql`
      SELECT s.id, s.name,
             SUM(i.total_myr - i.amount_paid_myr) FILTER (WHERE i.due_date >= CURRENT_DATE) AS current,
             SUM(i.total_myr - i.amount_paid_myr) FILTER (WHERE CURRENT_DATE - i.due_date BETWEEN 1 AND 30) AS d30,
             SUM(i.total_myr - i.amount_paid_myr) FILTER (WHERE CURRENT_DATE - i.due_date BETWEEN 31 AND 60) AS d60,
             SUM(i.total_myr - i.amount_paid_myr) FILTER (WHERE CURRENT_DATE - i.due_date BETWEEN 61 AND 90) AS d90,
             SUM(i.total_myr - i.amount_paid_myr) FILTER (WHERE CURRENT_DATE - i.due_date > 90) AS over90,
             SUM(i.total_myr - i.amount_paid_myr) AS total
      FROM supplier_invoices i JOIN suppliers s ON s.id = i.supplier_id
      WHERE i.status IN ('posted', 'partially_paid')
      GROUP BY s.id, s.name HAVING SUM(i.total_myr - i.amount_paid_myr) > 0
      ORDER BY total DESC
    `)
  ).rows as Record<string, string | null>[];
  const n = (v: string | null) => (v === null ? 0 : Number(v));
  return rows.map((r) => ({ supplierId: r.id as string, supplier: r.name as string, current: n(r.current), d30: n(r.d30), d60: n(r.d60), d90: n(r.d90), over90: n(r.over90), total: n(r.total) }));
}
