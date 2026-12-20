/**
 * Posts Shopify orders, refunds and payment transactions to the management ledger.
 *
 *   Sale (order date)        Dr 1100 Receivable  (net + shipping + tax + gift cards sold)
 *                            Dr 4020 Discounts   Cr 4000 Sales (gross)   Cr 4100 Shipping   Cr 2200 SST
 *                            Cr 2400 Customer credits & gift cards (gift cards sold)
 *   COGS (order date)        Dr 5000 COGS        Cr 1200 Inventory
 *   Refund (refund date)     Dr 4010 Returns     Dr 4100 Shipping  Dr 2200 SST   Dr 2400 (gift card refunded)
 *                            Cr 1100 Receivable
 *   COGS reversal (restock)  Dr 1200 Inventory   Cr 5000 COGS
 *   Payment received         Dr gateway account (1010 bank / 1020 clearing)   Cr 1100 Receivable
 *   Gateway fee (actual)     Dr 6200 Fees        Cr gateway account
 *   Refund paid out          Dr 1100 Receivable  Cr gateway account
 *
 * Gift card and store credit payments (gateways gift_card, shopify_store_credit) spend or create a balance
 * owed to the customer, so they post to 2400 rather than a clearing account unless a gateway rule says otherwise.
 *
 * Excluded orders (test, or cancelled before payment) post nothing; if they had been posted before the
 * exclusion became known, syncPosting books the reversal automatically.
 * Estimated gateway fees are a management estimate shown in profit reports only — never posted.
 */
import { eq } from "drizzle-orm";
import { schema, type Tx } from "@/lib/db";
import { ACC } from "@/lib/db/seed-data";
import { localDate } from "@/lib/dates";
import { toSen } from "@/lib/money";
import { syncPosting, type LedgerLine } from "./ledger";

type GatewayRule = { gateway: string; clearingAccountCode: string };

/** Shopify gateways that move a balance the shop owes its customers rather than money. */
const CUSTOMER_BALANCE_GATEWAYS = new Set(["gift_card", "shopify_store_credit"]);

async function gatewayAccount(tx: Tx, gateway: string | null, cache: Map<string, string>): Promise<string> {
  const key = (gateway ?? "").trim();
  if (cache.has(key)) return cache.get(key)!;
  const rules: GatewayRule[] = await tx.select({ gateway: schema.gatewayFeeRules.gateway, clearingAccountCode: schema.gatewayFeeRules.clearingAccountCode }).from(schema.gatewayFeeRules);
  const rule = rules.find((r) => r.gateway.toLowerCase() === key.toLowerCase());
  const code = rule?.clearingAccountCode ?? (CUSTOMER_BALANCE_GATEWAYS.has(key.toLowerCase()) ? ACC.customerCredits : ACC.gatewayClearing);
  cache.set(key, code);
  return code;
}

export async function postShopifyOrder(tx: Tx, orderId: string, opts: { userId?: string | null } = {}) {
  const [order] = await tx.select().from(schema.orders).where(eq(schema.orders.id, orderId)).limit(1);
  if (!order || !order.shopifyId) return;
  const ref = `Shopify order ${order.orderNumber}`;
  const date = localDate(order.processedAt);
  const adjDate = localDate(order.updatedAtSource ?? new Date());
  const excluded = order.isExcluded;
  const customerId = order.customerId;

  const gross = toSen(order.grossSales);
  const discount = toSen(order.discountAmount);
  const shipping = toSen(order.shippingIncome);
  const tax = toSen(order.totalTax);
  const giftCards = toSen(order.giftCardSales);
  const receivable = gross - discount + shipping + tax + giftCards;

  const sale: LedgerLine[] = excluded
    ? []
    : [
        { account: ACC.receivable, debit: receivable, description: ref },
        { account: ACC.discounts, debit: discount, description: "Discounts" },
        { account: ACC.sales, credit: gross, description: "Gross product sales" },
        { account: ACC.shippingIncome, credit: shipping, description: "Shipping charged" },
        { account: ACC.sstPayable, credit: tax, description: "Tax collected" },
        { account: ACC.customerCredits, credit: giftCards, description: "Gift cards sold" },
      ];
  await syncPosting(tx, { sourceType: "shopify_order", sourceId: order.shopifyId, eventBase: "sale", date, adjustmentDate: adjDate, description: ref, lines: sale, customerId, userId: opts.userId });

  const cogs = excluded ? 0 : toSen(order.cogs);
  await syncPosting(tx, {
    sourceType: "shopify_order",
    sourceId: order.shopifyId,
    eventBase: "cogs",
    date,
    adjustmentDate: adjDate,
    description: `COGS — ${ref}`,
    lines: cogs ? [{ account: ACC.cogs, debit: cogs }, { account: ACC.inventory, credit: cogs }] : [],
    userId: opts.userId,
  });

  const refunds = await tx.select().from(schema.orderRefunds).where(eq(schema.orderRefunds.orderId, order.id));
  for (const r of refunds) {
    if (!r.shopifyId) continue;
    const rDate = localDate(r.refundedAt);
    const total = excluded ? 0 : toSen(r.totalRefunded);
    const returns = excluded ? 0 : toSen(r.returnsAmount);
    const refundTax = excluded ? 0 : toSen(r.taxRefunded);
    const giftCardRefunded = excluded ? 0 : toSen(r.giftCardRefunded);
    const refundShipping = total - returns - refundTax - giftCardRefunded;
    await syncPosting(tx, {
      sourceType: "shopify_refund",
      sourceId: r.shopifyId,
      eventBase: "refund",
      date: rDate,
      description: `Refund — ${ref}`,
      lines: total
        ? [
            { account: ACC.returns, debit: returns, description: "Returns" },
            { account: ACC.shippingIncome, debit: refundShipping, description: "Shipping refunded" },
            { account: ACC.sstPayable, debit: refundTax, description: "Tax refunded" },
            { account: ACC.customerCredits, debit: giftCardRefunded, description: "Gift card refunded" },
            { account: ACC.receivable, credit: total, description: ref },
          ]
        : [],
      customerId,
      userId: opts.userId,
    });
    const reversed = excluded ? 0 : toSen(r.cogsReversed);
    await syncPosting(tx, {
      sourceType: "shopify_refund",
      sourceId: r.shopifyId,
      eventBase: "cogs",
      date: rDate,
      description: `COGS reversal (restocked) — ${ref}`,
      lines: reversed ? [{ account: ACC.inventory, debit: reversed }, { account: ACC.cogs, credit: reversed }] : [],
      userId: opts.userId,
    });
  }

  const txns = await tx.select().from(schema.orderTransactions).where(eq(schema.orderTransactions.orderId, order.id));
  const cache = new Map<string, string>();
  for (const t of txns) {
    if (!t.shopifyId) continue;
    const ok = t.status === "SUCCESS" && !order.test;
    const amt = toSen(t.amount);
    const fee = toSen(t.fee);
    const acct = await gatewayAccount(tx, t.gateway, cache);
    const tDate = localDate(t.processedAt ?? order.processedAt);
    let lines: LedgerLine[] = [];
    if (ok && (t.kind === "SALE" || t.kind === "CAPTURE")) {
      lines = [
        { account: acct, debit: amt, description: `Payment via ${t.gateway ?? "gateway"}` },
        { account: ACC.receivable, credit: amt, description: ref },
        { account: ACC.gatewayFees, debit: fee, description: "Gateway fee" },
        { account: acct, credit: fee, description: "Gateway fee" },
      ];
    } else if (ok && t.kind === "REFUND") {
      lines = [
        { account: ACC.receivable, debit: amt, description: ref },
        { account: acct, credit: amt, description: `Refund paid via ${t.gateway ?? "gateway"}` },
        { account: ACC.gatewayFees, debit: fee, description: "Gateway fee" },
        { account: acct, credit: fee, description: "Gateway fee" },
      ];
    }
    await syncPosting(tx, {
      sourceType: "shopify_transaction",
      sourceId: t.shopifyId,
      eventBase: "payment",
      date: tDate,
      description: `${t.kind === "REFUND" ? "Refund payment" : "Payment"} — ${ref}`,
      lines,
      customerId,
      userId: opts.userId,
    });
  }
}
