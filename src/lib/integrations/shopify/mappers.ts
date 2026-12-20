/**
 * Pure mapping and calculation rules for Shopify data. No I/O here, so every rule is unit-tested.
 * All arithmetic is in integer sen (1/100 MYR) to avoid floating-point drift.
 *
 * Revenue recognition (management accounts):
 *  - Gross sales  = original unit price × effective quantity, excluding tax.
 *  - Discounts    = gross − net, where net uses Shopify's price after ALL discounts (line + order level).
 *  - Net sales    = product sales after discounts, excluding tax and shipping.
 *  - Shipping income = shipping charged after shipping discounts, excluding tax.
 *  - Returns are recognised on the refund date, from the money actually refunded (not line subtotals:
 *    Shopify reports full line subtotals on cancelled-before-payment orders even though nothing was refunded).
 *  - Test orders and orders cancelled before any payment was captured are excluded from sales.
 *  - Gift cards sold are not sales: the money is owed to the holder until spent (2400). They are kept out of
 *    the product lines, and a refund of a gift card line reduces that liability, not sales.
 */
import { fromSen, toSen, type Sen } from "@/lib/money";
import type { SCustomer, SLineItem, SOrder, SRefund, STransaction } from "./types";

export const amount = (m: { shopMoney: { amount: string } } | null | undefined): Sen => toSen(m?.shopMoney.amount ?? 0);

/* ───────────── Variants: size / colour / design from option names ───────────── */

const COLOR_RE = /^(colou?r|warna|shade)$/i;
const SIZE_RE = /^(size|saiz|ukuran|fit size)$/i;
const DESIGN_RE = /^(design|style|pattern|print|motif|corak|variant|edition)$/i;

export function variantAttributes(options: { name: string; value: string }[]) {
  const pick = (re: RegExp) => options.find((o) => re.test(o.name.trim()))?.value ?? null;
  const real = options.filter((o) => !(o.name === "Title" && o.value === "Default Title"));
  return { color: pick(COLOR_RE), size: pick(SIZE_RE), design: pick(DESIGN_RE), options: real };
}

/* ───────────── Orders ───────────── */

export type LineCalc = {
  shopifyId: string;
  variantShopifyId: string | null;
  productShopifyId: string | null;
  sku: string | null;
  title: string;
  variantTitle: string | null;
  quantity: number; // effective sold quantity (original minus items removed by order edits)
  currentQuantity: number;
  unitPrice: Sen;
  gross: Sen;
  discount: Sen;
  net: Sen;
  tax: Sen;
};

export type RefundCalc = {
  shopifyId: string;
  refundedAt: string;
  note: string | null;
  totalRefunded: Sen;
  returnsAmount: Sen; // product value refunded, excluding tax
  shippingRefunded: Sen; // excluding tax
  taxRefunded: Sen;
  giftCardRefunded: Sen; // refund of a gift card sold on the order (part of the money, not of returns)
  lines: { lineShopifyId: string | null; quantity: number; restockType: string; locationShopifyId: string | null; subtotal: Sen; tax: Sen; restocked: boolean }[];
};

export type TransactionCalc = {
  shopifyId: string;
  kind: string;
  status: string;
  gateway: string | null;
  amount: Sen;
  fee: Sen;
  processedAt: string | null;
};

export type OrderCalc = {
  gross: Sen;
  discount: Sen;
  net: Sen;
  shippingCharged: Sen; // after shipping discounts, incl. tax when taxes are included
  shippingIncome: Sen; // excluding tax
  giftCardSold: Sen; // gift cards sold on the order: a liability (2400), not sales
  tax: Sen;
  total: Sen;
  captured: Sen;
  refundedMoney: Sen;
  amountReceived: Sen;
  feesActual: Sen;
  isExcluded: boolean;
  excludedReason: string | null;
  lines: LineCalc[];
  refunds: RefundCalc[];
  transactions: TransactionCalc[];
  warnings: string[];
};

const RESTOCKED = new Set(["RETURN", "CANCEL", "LEGACY_RESTOCK"]);

export function mapTransactions(txns: STransaction[]): TransactionCalc[] {
  return txns.map((t) => ({
    shopifyId: t.id,
    kind: t.kind,
    status: t.status,
    gateway: t.gateway,
    amount: amount(t.amountSet),
    fee: t.fees.reduce((a, f) => a + toSen(f.amount.amount), 0),
    processedAt: t.processedAt,
  }));
}

export function mapRefund(r: SRefund, giftCardLineIds: ReadonlySet<string> = new Set()): RefundCalc {
  const totalRefunded = amount(r.totalRefundedSet);
  const lines = r.refundLineItems.nodes.map((l) => ({
    lineShopifyId: l.lineItem?.id ?? null,
    quantity: l.quantity,
    restockType: l.restockType,
    locationShopifyId: l.location?.id ?? null,
    subtotal: amount(l.subtotalSet),
    tax: amount(l.totalTaxSet),
    restocked: RESTOCKED.has(l.restockType),
  }));
  if (totalRefunded === 0) {
    // Cancellation or restock with no money returned: no financial effect.
    return { shopifyId: r.id, refundedAt: r.createdAt, note: r.note, totalRefunded: 0, returnsAmount: 0, shippingRefunded: 0, taxRefunded: 0, giftCardRefunded: 0, lines };
  }
  const lineTax = lines.reduce((a, l) => a + l.tax, 0);
  const shipSubtotal = r.refundShippingLines.nodes.reduce((a, s) => a + amount(s.subtotalAmountSet), 0);
  const shipTax = r.refundShippingLines.nodes.reduce((a, s) => a + amount(s.taxAmountSet), 0);
  let taxRefunded = Math.min(lineTax + shipTax, totalRefunded);
  let shippingRefunded = Math.min(shipSubtotal, totalRefunded - taxRefunded);
  let returnsAmount = totalRefunded - taxRefunded - shippingRefunded;
  if (returnsAmount < 0) {
    returnsAmount = 0;
    shippingRefunded = Math.max(0, totalRefunded - taxRefunded);
    taxRefunded = totalRefunded - shippingRefunded;
  }
  // Gift cards carry no tax, so their refunded value comes out of the product part of the money.
  const giftCardSubtotal = lines.reduce((a, l) => a + (l.lineShopifyId && giftCardLineIds.has(l.lineShopifyId) ? l.subtotal : 0), 0);
  const giftCardRefunded = Math.min(giftCardSubtotal, returnsAmount);
  returnsAmount -= giftCardRefunded;
  return { shopifyId: r.id, refundedAt: r.createdAt, note: r.note, totalRefunded, returnsAmount, shippingRefunded, taxRefunded, giftCardRefunded, lines };
}

export function computeOrder(order: SOrder, lineItems: SLineItem[], refunds: SRefund[], txns: STransaction[]): OrderCalc {
  const warnings: string[] = [];
  const giftCardLineIds = new Set(lineItems.filter((li) => li.isGiftCard).map((li) => li.id));
  const refundCalcs = refunds.map((r) => mapRefund(r, giftCardLineIds));
  const refundedQty = new Map<string, number>();
  for (const r of refundCalcs) for (const l of r.lines) if (l.lineShopifyId) refundedQty.set(l.lineShopifyId, (refundedQty.get(l.lineShopifyId) ?? 0) + l.quantity);
  const effectiveQty = (li: SLineItem) => li.quantity - Math.max(0, li.quantity - li.currentQuantity - (refundedQty.get(li.id) ?? 0));

  // Gift cards sold: the amount charged, owed to the holder until spent.
  const giftCardSold = lineItems.filter((li) => li.isGiftCard).reduce((a, li) => a + amount(li.discountedUnitPriceAfterAllDiscountsSet) * effectiveQty(li), 0);
  const productItems = lineItems.filter((li) => !li.isGiftCard);

  const lines: LineCalc[] = productItems.map((li) => {
    const qty = effectiveQty(li);
    const unitOriginal = amount(li.originalUnitPriceSet);
    const unitAfter = amount(li.discountedUnitPriceAfterAllDiscountsSet);
    const tax = qty === li.quantity ? li.taxLines.reduce((a, t) => a + amount(t.priceSet), 0) : Math.round((li.taxLines.reduce((a, t) => a + amount(t.priceSet), 0) * qty) / Math.max(1, li.quantity));
    const grossIncl = unitOriginal * qty;
    const netIncl = unitAfter * qty;
    let gross = grossIncl;
    let net = netIncl;
    if (order.taxesIncluded && tax > 0) {
      net = netIncl - tax;
      gross = netIncl > 0 ? Math.round(grossIncl * (net / netIncl)) : grossIncl - tax;
    }
    return {
      shopifyId: li.id,
      variantShopifyId: li.variant?.id ?? null,
      productShopifyId: li.product?.id ?? null,
      sku: li.sku,
      title: li.title,
      variantTitle: li.variantTitle,
      quantity: qty,
      currentQuantity: li.currentQuantity,
      unitPrice: unitOriginal,
      gross,
      discount: gross - net,
      net,
      tax,
    };
  });

  const lineTaxTotal = lines.reduce((a, l) => a + l.tax, 0);
  const totalTax = amount(order.totalTaxSet);

  // Per-unit rounding can leave a few sen between Σ line nets and Shopify's subtotal (after all discounts).
  const editedAway = lines.some((l, i) => l.quantity !== productItems[i].quantity);
  if (!editedAway && lines.length) {
    const subtotalExTax = amount(order.subtotalPriceSet) - (order.taxesIncluded ? lineTaxTotal : 0) - giftCardSold;
    const diff = subtotalExTax - lines.reduce((a, l) => a + l.net, 0);
    const tolerance = lines.reduce((a, l) => a + l.quantity, 0);
    if (diff !== 0 && Math.abs(diff) <= tolerance) {
      const target = lines.reduce((best, l) => (l.net > best.net ? l : best), lines[0]);
      target.net += diff;
      target.discount -= diff;
    } else if (diff !== 0) {
      warnings.push(`Line totals differ from Shopify subtotal by RM ${fromSen(diff)}`);
    }
  }

  const shippingCharged = order.shippingLines.nodes.reduce((a, s) => a + amount(s.discountedPriceSet), 0);
  const shippingTax = Math.max(0, totalTax - lineTaxTotal);
  const shippingIncome = order.taxesIncluded ? shippingCharged - shippingTax : shippingCharged;

  const transactions = mapTransactions(txns);
  const ok = transactions.filter((t) => t.status === "SUCCESS");
  const captured = ok.filter((t) => t.kind === "SALE" || t.kind === "CAPTURE").reduce((a, t) => a + t.amount, 0);
  const refundedMoney = ok.filter((t) => t.kind === "REFUND").reduce((a, t) => a + t.amount, 0);
  const feesActual = ok.reduce((a, t) => a + t.fee, 0);

  let isExcluded = false;
  let excludedReason: string | null = null;
  if (order.test) {
    isExcluded = true;
    excludedReason = "Test order";
  } else if (order.cancelledAt && captured === 0) {
    isExcluded = true;
    excludedReason = "Cancelled before payment was received";
  }

  const gross = lines.reduce((a, l) => a + l.gross, 0);
  const net = lines.reduce((a, l) => a + l.net, 0);
  const total = amount(order.totalPriceSet);
  const computedTotal = net + shippingIncome + totalTax + giftCardSold;

  // Native exchanges change the order without a separate refund for the returned items. How Shopify reports
  // them has not been confirmed against a real exchange, so they are flagged for a check, not guessed at.
  for (const ret of order.returns?.nodes ?? []) {
    const exchanged = ret.exchangeLineItems.nodes.reduce((a, x) => a + (x.processedQuantity ?? 0), 0);
    if (exchanged > 0) warnings.push(`Exchange ${ret.name} (${exchanged} item${exchanged === 1 ? "" : "s"}) was processed in Shopify. Check this order's returns and receivable on the receivables reconciliation.`);
  }
  if (Math.abs(computedTotal - total) > Math.max(5, lines.length)) {
    warnings.push(`Computed order total RM ${fromSen(computedTotal)} differs from Shopify total RM ${fromSen(total)}`);
  }

  return {
    gross,
    discount: gross - net,
    net,
    shippingCharged,
    shippingIncome,
    giftCardSold,
    tax: totalTax,
    total,
    captured,
    refundedMoney,
    amountReceived: captured - refundedMoney,
    feesActual,
    isExcluded,
    excludedReason,
    lines,
    refunds: refundCalcs,
    transactions,
    warnings,
  };
}

/* ───────────── Attribution ───────────── */

const UTM_KEYS = ["source", "medium", "campaign", "content", "term"] as const;
type Utm = Record<(typeof UTM_KEYS)[number], string | null>;

function utmFromUrl(url: string | null | undefined): Utm | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    const out = Object.fromEntries(UTM_KEYS.map((k) => [k, u.searchParams.get(`utm_${k}`)])) as Utm;
    return Object.values(out).some(Boolean) ? out : null;
  } catch {
    return null;
  }
}

/** Last-visit UTM parameters (falling back to the landing-page query string) and first-visit source/campaign. */
export function attribution(order: SOrder) {
  const last = order.customerJourneySummary?.lastVisit ?? null;
  const first = order.customerJourneySummary?.firstVisit ?? null;
  const lastUtm: Utm | null = (last?.utmParameters as Utm | null) ?? utmFromUrl(last?.landingPage);
  const firstUtm: Utm | null = (first?.utmParameters as Utm | null) ?? utmFromUrl(first?.landingPage);
  const clean = (v: string | null | undefined) => (v ? v.trim().toLowerCase().slice(0, 200) : null);
  return {
    utmSource: clean(lastUtm?.source),
    utmMedium: clean(lastUtm?.medium),
    utmCampaign: clean(lastUtm?.campaign),
    utmContent: clean(lastUtm?.content),
    utmTerm: clean(lastUtm?.term),
    firstUtmSource: clean(firstUtm?.source),
    firstUtmCampaign: clean(firstUtm?.campaign),
    referrerSource: last?.source?.slice(0, 200) ?? null,
    landingPage: last?.landingPage?.slice(0, 500) ?? null,
  };
}

export function channelFor(sourceName: string | null): string {
  switch (sourceName) {
    case null:
    case "":
    case "web":
      return "online_store";
    case "pos":
      return "pos";
    case "shopify_draft_order":
      return "draft_order";
    case "iphone":
    case "android":
      return "shopify_mobile";
    default:
      return sourceName;
  }
}

/* ───────────── Customers ───────────── */

export function mapCustomer(c: SCustomer) {
  return {
    shopifyId: c.id,
    firstName: c.firstName,
    lastName: c.lastName,
    email: c.defaultEmailAddress?.emailAddress ?? null,
    phone: c.defaultPhoneNumber?.phoneNumber ?? null,
    city: c.defaultAddress?.city ?? null,
    state: c.defaultAddress?.province ?? null,
    country: c.defaultAddress?.country ?? null,
    countryCode: c.defaultAddress?.countryCodeV2 ?? null,
    postcode: c.defaultAddress?.zip ?? null,
    emailMarketingState: c.defaultEmailAddress?.marketingState ?? null,
    emailMarketingConsentAt: c.defaultEmailAddress?.marketingUpdatedAt ? new Date(c.defaultEmailAddress.marketingUpdatedAt) : null,
    tags: c.tags,
    accountState: c.state,
    note: c.note,
    createdAtSource: new Date(c.createdAt),
    updatedAtSource: new Date(c.updatedAt),
  };
}

/** Converts Shopify weight to grams. */
export function weightGrams(w: { value: number; unit: string } | null | undefined): number | null {
  if (!w || !Number.isFinite(w.value)) return null;
  const factor: Record<string, number> = { GRAMS: 1, KILOGRAMS: 1000, OUNCES: 28.3495, POUNDS: 453.592 };
  return Math.round(w.value * (factor[w.unit] ?? 1));
}

/** Shopify quantities array → record. */
export function quantities(q: { name: string; quantity: number }[]) {
  const get = (n: string) => q.find((x) => x.name === n)?.quantity ?? 0;
  return { available: get("available"), onHand: get("on_hand"), committed: get("committed"), reserved: get("reserved"), damaged: get("damaged"), incoming: get("incoming") };
}
