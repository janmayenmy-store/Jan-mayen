import { z } from "zod";
import { optDate, optNum, optText, optUuid, reqDate } from "@/lib/form-schemas";

/** Request schemas for the purchasing APIs. Blank form values arrive as null. */

const currency = z.string().trim().length(3).toUpperCase().nullish().transform((v) => v ?? "MYR");
const rate = z.number().positive().max(100_000).nullish().transform((v) => v ?? 1);
const qty = z.number().int("Whole units only").positive("Must be more than zero");

export const REQUISITION_SCHEMA = z.object({
  neededBy: optDate,
  note: optText(1000),
  lines: z
    .array(z.object({ variantId: z.string().uuid("Pick a product"), quantity: qty, supplierId: optUuid, estimatedUnitCost: optNum(1_000_000), note: optText(300) }))
    .min(1, "Add at least one item"),
});

export const PURCHASE_ORDER_SCHEMA = z.object({
  supplierId: z.string().uuid("Choose a supplier"),
  orderDate: reqDate,
  expectedDate: optDate,
  currency,
  exchangeRate: rate,
  note: optText(1000),
  lines: z
    .array(z.object({ variantId: z.string().uuid("Pick a product"), quantity: qty, unitCost: z.number().min(0).max(1_000_000), description: optText(300) }))
    .min(1, "Add at least one item"),
});

export const GOODS_RECEIPT_SCHEMA = z.object({
  purchaseOrderId: z.string().uuid(),
  warehouseId: z.string().uuid("Choose a warehouse"),
  receivedDate: reqDate,
  note: optText(1000),
  lines: z.array(z.object({ purchaseOrderLineId: z.string().uuid(), quantity: z.number().int().min(0) })),
  charges: z
    .array(
      z.object({
        chargeType: z.enum(["shipping", "import_duty", "packaging", "insurance", "customs_clearance", "other"]),
        description: optText(200),
        amount: z.number().positive().max(10_000_000),
        allocationMethod: z.enum(["value", "quantity", "weight"]),
        supplierId: optUuid,
      }),
    )
    .default([]),
});

export const SUPPLIER_INVOICE_SCHEMA = z.object({
  supplierId: z.string().uuid("Choose a supplier"),
  supplierInvoiceNo: z.string().trim().min(1, "Enter the supplier's invoice number").max(60),
  purchaseOrderId: optUuid,
  goodsReceiptId: optUuid,
  invoiceDate: reqDate,
  dueDate: optDate,
  currency,
  exchangeRate: rate,
  note: optText(1000),
  lines: z
    .array(
      z.object({
        description: z.string().trim().min(1, "Describe the line").max(300),
        accountCode: z.string().trim().min(1, "Choose an account").max(10),
        quantity: z.number().positive().max(1_000_000),
        unitPrice: z.number().min(0).max(10_000_000),
        taxAmount: z.number().min(0).max(10_000_000).nullish().transform((v) => v ?? 0),
        taxCode: optText(20),
      }),
    )
    .min(1, "Add at least one line"),
});

const ALLOCATION = z.object({ supplierInvoiceId: z.string().uuid(), amount: z.number().min(0).max(100_000_000), settle: z.boolean().optional() });

export const SUPPLIER_PAYMENT_SCHEMA = z.object({
  supplierId: z.string().uuid("Choose a supplier"),
  paymentDate: reqDate,
  bankAccountId: z.string().uuid("Choose the bank account paid from"),
  amount: z.number().positive("Enter the amount paid").max(100_000_000),
  reference: optText(80),
  note: optText(500),
  allocations: z.array(ALLOCATION).default([]),
});

export const PAYMENT_ALLOCATE_SCHEMA = z.object({
  allocations: z.array(ALLOCATION).min(1, "Allocate to at least one invoice"),
});
