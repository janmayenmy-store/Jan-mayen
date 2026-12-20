/**
 * Shopify → ERP synchronisation.
 *
 * Direction and ownership
 *  - Shopify owns the storefront data (titles, prices, variants, orders, customers, Shopify-location stock).
 *    The sync overwrites only those Shopify-owned fields; ERP-only fields (reorder points, suppliers, season,
 *    primary collection, ERP average cost …) are never touched by an import.
 *  - Nothing here writes to Shopify. The only write path to Shopify is the optional stock push (push.ts).
 *
 * Duplicate prevention: every external record is keyed by its Shopify GID (unique index), so re-running a
 * sync, or receiving the same webhook twice, updates the same row. Stock movements carry idempotency keys.
 *
 * Incremental imports use an updated_at watermark with a 10-minute overlap (Shopify's search index can lag).
 */
import { and, eq, inArray, isNull, notInArray, sql } from "drizzle-orm";
import { db, schema, type Tx } from "@/lib/db";
import { localDate } from "@/lib/dates";
import { logger } from "@/lib/logger";
import { fromSen, toSen } from "@/lib/money";
import { notify } from "@/lib/notifications";
import { getSettings } from "@/lib/settings";
import { applyShopifyLevel, addLayer, consumeLayers, currentUnitCost, recordMovement } from "@/lib/services/inventory";
import { postShopifyOrder } from "@/lib/services/sales-posting";
import { SyncRun, getWatermark, isoMinus, withSyncLock, type Trigger } from "@/lib/sync/runs";
import { requireShopifyClient, type ShopifyClient } from "./client";
import { attribution, channelFor, computeOrder, mapCustomer, quantities, variantAttributes, weightGrams } from "./mappers";
import * as Q from "./queries";
import type { SCustomer, SFulfillment, SInventoryLevel, SLineItem, SLocation, SOrder, SProduct, SRefund, STransaction, SVariant } from "./types";

const OVERLAP_MINUTES = 10;
const legacyId = (gid: string) => gid.split("/").pop()!.split("?")[0];
const d = (s: string | null | undefined) => (s ? new Date(s) : null);
const searchTime = (date: Date) => `'${date.toISOString()}'`;

/* ───────────────────────────── Locations ───────────────────────────── */

export async function syncLocations(client: ShopifyClient) {
  const data = await client.request<{ shop: { name: string; myshopifyDomain: string; currencyCode: string; ianaTimezone: string; plan: { publicDisplayName: string } }; locations: { nodes: SLocation[] } }>(Q.SHOP_QUERY);
  for (const loc of data.locations.nodes) {
    const address = [loc.address?.address1, loc.address?.city, loc.address?.province, loc.address?.countryCode].filter(Boolean).join(", ");
    await db()
      .insert(schema.warehouses)
      .values({ code: `SHOP-${legacyId(loc.id)}`, name: loc.name, type: "shopify_location", shopifyLocationId: loc.id, address, isActive: loc.isActive })
      .onConflictDoUpdate({ target: schema.warehouses.shopifyLocationId, set: { name: loc.name, address, isActive: loc.isActive, updatedAt: new Date() } });
  }
  return data.shop;
}

async function warehouseMap() {
  const rows = await db()
    .select({ id: schema.warehouses.id, shopifyLocationId: schema.warehouses.shopifyLocationId })
    .from(schema.warehouses)
    .where(eq(schema.warehouses.type, "shopify_location"));
  return new Map(rows.filter((r) => r.shopifyLocationId).map((r) => [r.shopifyLocationId!, r.id]));
}

/* ───────────────────────────── Products & variants ───────────────────────────── */

async function upsertProduct(tx: Tx, p: SProduct): Promise<{ id: string; created: boolean }> {
  const images = [
    ...(p.featuredMedia?.preview?.image ? [p.featuredMedia.preview.image] : []),
    ...p.media.nodes.map((m) => m.preview?.image).filter((x): x is { url: string; altText?: string | null } => !!x),
  ].filter((img, i, arr) => arr.findIndex((o) => o.url === img.url) === i);
  const values = {
    shopifyId: p.id,
    title: p.title,
    handle: p.handle,
    descriptionHtml: p.descriptionHtml,
    productType: p.productType || null,
    category: p.category?.fullName ?? null,
    vendor: p.vendor,
    status: p.status,
    tags: p.tags,
    imageUrl: images[0]?.url ?? null,
    images: images.map((i) => ({ url: i.url, altText: i.altText ?? null })),
    source: "shopify" as const,
    createdAtSource: new Date(p.createdAt),
    updatedAtSource: new Date(p.updatedAt),
    syncedAt: new Date(),
    deletedAt: null,
  };
  const [existing] = await tx.select({ id: schema.products.id, collectionName: schema.products.collectionName }).from(schema.products).where(eq(schema.products.shopifyId, p.id)).limit(1);
  const primaryCollection = p.collections.nodes[0]?.title ?? null;
  let id: string;
  if (existing) {
    await tx
      .update(schema.products)
      .set({ ...values, collectionName: existing.collectionName ?? primaryCollection, updatedAt: new Date() })
      .where(eq(schema.products.id, existing.id));
    id = existing.id;
  } else {
    const [row] = await tx.insert(schema.products).values({ ...values, collectionName: primaryCollection }).returning({ id: schema.products.id });
    id = row.id;
  }

  // Collections membership mirrors Shopify.
  const collectionIds: string[] = [];
  for (const c of p.collections.nodes) {
    const [row] = await tx
      .insert(schema.collections)
      .values({ shopifyId: c.id, title: c.title, handle: c.handle })
      .onConflictDoUpdate({ target: schema.collections.shopifyId, set: { title: c.title, handle: c.handle } })
      .returning({ id: schema.collections.id });
    collectionIds.push(row.id);
  }
  await tx.delete(schema.productCollections).where(
    collectionIds.length
      ? and(eq(schema.productCollections.productId, id), notInArray(schema.productCollections.collectionId, collectionIds))
      : eq(schema.productCollections.productId, id),
  );
  for (const cid of collectionIds) {
    await tx.insert(schema.productCollections).values({ productId: id, collectionId: cid }).onConflictDoNothing();
  }
  return { id, created: !existing };
}

async function upsertVariant(tx: Tx, v: SVariant, productId: string): Promise<{ id: string; created: boolean }> {
  const attrs = variantAttributes(v.selectedOptions);
  const values = {
    productId,
    shopifyId: v.id,
    shopifyInventoryItemId: v.inventoryItem?.id ?? null,
    sku: v.sku?.trim() || null,
    barcode: v.barcodes.nodes[0]?.value ?? null,
    title: v.title,
    color: attrs.color,
    size: attrs.size,
    design: attrs.design,
    options: attrs.options,
    position: v.position,
    price: v.price,
    compareAtPrice: v.compareAtPrice,
    shopifyUnitCost: v.inventoryItem?.unitCost?.amount ?? null,
    tracked: v.inventoryItem?.tracked ?? false,
    taxable: v.taxable,
    imageUrl: v.media.nodes[0]?.preview?.image?.url ?? null,
    weightGrams: weightGrams(v.inventoryItem?.measurement?.weight),
    createdAtSource: new Date(v.createdAt),
    deletedAt: null,
  };
  const [existing] = await tx.select({ id: schema.variants.id }).from(schema.variants).where(eq(schema.variants.shopifyId, v.id)).limit(1);
  if (existing) {
    await tx.update(schema.variants).set({ ...values, updatedAt: new Date() }).where(eq(schema.variants.id, existing.id));
    return { id: existing.id, created: false };
  }
  const [row] = await tx.insert(schema.variants).values(values).returning({ id: schema.variants.id });
  return { id: row.id, created: true };
}

async function productIdFor(client: ShopifyClient, shopifyProductId: string): Promise<string> {
  const [row] = await db().select({ id: schema.products.id }).from(schema.products).where(eq(schema.products.shopifyId, shopifyProductId)).limit(1);
  if (row) return row.id;
  const data = await client.request<{ product: SProduct | null }>(Q.PRODUCT_BY_ID_QUERY, { id: shopifyProductId });
  if (!data.product) throw new Error(`Product ${shopifyProductId} no longer exists in Shopify`);
  return db().transaction(async (tx) => (await upsertProduct(tx, data.product!)).id);
}

export async function syncProducts(opts: { trigger: Trigger; userId?: string | null; full?: boolean }) {
  const client = await requireShopifyClient();
  return withSyncLock("shopify:products", async () => {
    const run = await SyncRun.start("shopify", "products", opts.trigger, opts.userId);
    let watermark = opts.full ? null : await getWatermark("shopify", "products");
    const q = watermark ? `updated_at:>=${searchTime(isoMinus(watermark, OVERLAP_MINUTES))}` : null;
    let maxSeen: Date | null = watermark;
    try {
      await syncLocations(client);
      for await (const page of client.paginate<{ products: { pageInfo: Q_PageInfo; nodes: SProduct[] } }, SProduct>(Q.PRODUCTS_QUERY, { first: 20, q }, (r) => r.products)) {
        for (const p of page) {
          run.processed++;
          try {
            const res = await db().transaction((tx) => upsertProduct(tx, p));
            res.created ? run.created++ : run.updated++;
            await run.resolveErrors(p.id);
          } catch (err) {
            await run.recordError(p.id, err, { title: p.title });
          }
          const u = new Date(p.updatedAt);
          if (!maxSeen || u > maxSeen) maxSeen = u;
        }
      }

      // Variants have their own updated_at, so they are synced with their own query.
      let variantsSeen = 0;
      for await (const page of client.paginate<{ productVariants: { pageInfo: Q_PageInfo; nodes: SVariant[] } }, SVariant>(Q.VARIANTS_QUERY, { first: 50, q }, (r) => r.productVariants)) {
        for (const v of page) {
          variantsSeen++;
          try {
            const productId = await productIdFor(client, v.product.id);
            await db().transaction((tx) => upsertVariant(tx, v, productId));
            await run.resolveErrors(v.id);
          } catch (err) {
            await run.recordError(v.id, err, { title: v.title, sku: v.sku });
          }
          const u = new Date(v.updatedAt);
          if (!maxSeen || u > maxSeen) maxSeen = u;
        }
      }
      run.details.variants = variantsSeen;

      if (opts.full) run.details.archivedInErp = await reconcileDeletedProducts(client);
      watermark = maxSeen;
      await run.finish({ watermark });
    } catch (err) {
      await run.finish({ error: err, watermark: maxSeen });
      throw err;
    }
    return run;
  });
}
type Q_PageInfo = { hasNextPage: boolean; endCursor: string | null };

/** On a full sync, products that no longer exist in Shopify are soft-deleted (history is kept). */
async function reconcileDeletedProducts(client: ShopifyClient) {
  const ids = new Set<string>();
  for await (const page of client.paginate<{ products: { pageInfo: Q_PageInfo; nodes: { id: string }[] } }, { id: string }>(Q.PRODUCT_IDS_QUERY, { first: 250 }, (r) => r.products)) {
    for (const p of page) ids.add(p.id);
  }
  const local = await db()
    .select({ id: schema.products.id, shopifyId: schema.products.shopifyId })
    .from(schema.products)
    .where(and(eq(schema.products.source, "shopify"), isNull(schema.products.deletedAt)));
  const gone = local.filter((p) => p.shopifyId && !ids.has(p.shopifyId)).map((p) => p.id);
  if (gone.length) {
    await db().update(schema.products).set({ deletedAt: new Date(), status: "ARCHIVED" }).where(inArray(schema.products.id, gone));
    await db().update(schema.variants).set({ deletedAt: new Date() }).where(inArray(schema.variants.productId, gone));
  }
  return gone.length;
}

/** Re-imports one product and all of its variants (webhook products/create|update). */
export async function syncProductById(shopifyProductId: string) {
  const client = await requireShopifyClient();
  const data = await client.request<{ product: SProduct | null }>(Q.PRODUCT_BY_ID_QUERY, { id: shopifyProductId });
  if (!data.product) return markProductDeleted(shopifyProductId);
  const productId = await db().transaction(async (tx) => (await upsertProduct(tx, data.product!)).id);
  const seen: string[] = [];
  for await (const page of client.paginate<{ productVariants: { pageInfo: Q_PageInfo; nodes: SVariant[] } }, SVariant>(
    Q.VARIANTS_QUERY,
    { first: 50, q: `product_id:${legacyId(shopifyProductId)}` },
    (r) => r.productVariants,
  )) {
    for (const v of page) {
      await db().transaction((tx) => upsertVariant(tx, v, productId));
      seen.push(v.id);
    }
  }
  // Variants removed in Shopify are soft-deleted so their sales history stays intact.
  await db()
    .update(schema.variants)
    .set({ deletedAt: new Date() })
    .where(and(eq(schema.variants.productId, productId), isNull(schema.variants.deletedAt), seen.length ? notInArray(schema.variants.shopifyId, seen) : sql`true`));
  return productId;
}

export async function markProductDeleted(shopifyProductId: string) {
  const [p] = await db()
    .update(schema.products)
    .set({ deletedAt: new Date(), status: "ARCHIVED", updatedAt: new Date() })
    .where(eq(schema.products.shopifyId, shopifyProductId))
    .returning({ id: schema.products.id });
  if (p) await db().update(schema.variants).set({ deletedAt: new Date() }).where(eq(schema.variants.productId, p.id));
  return p?.id ?? null;
}

/* ───────────────────────────── Customers ───────────────────────────── */

async function upsertCustomer(c: SCustomer): Promise<{ id: string; created: boolean }> {
  const values = { ...mapCustomer(c), syncedAt: new Date() };
  const [existing] = await db().select({ id: schema.customers.id }).from(schema.customers).where(eq(schema.customers.shopifyId, c.id)).limit(1);
  if (existing) {
    await db().update(schema.customers).set({ ...values, updatedAt: new Date() }).where(eq(schema.customers.id, existing.id));
    return { id: existing.id, created: false };
  }
  const [row] = await db().insert(schema.customers).values(values).returning({ id: schema.customers.id });
  return { id: row.id, created: true };
}

export async function syncCustomers(opts: { trigger: Trigger; userId?: string | null; full?: boolean }) {
  const client = await requireShopifyClient();
  return withSyncLock("shopify:customers", async () => {
    const run = await SyncRun.start("shopify", "customers", opts.trigger, opts.userId);
    const watermark = opts.full ? null : await getWatermark("shopify", "customers");
    const q = watermark ? `updated_at:>=${searchTime(isoMinus(watermark, OVERLAP_MINUTES))}` : null;
    let maxSeen: Date | null = watermark;
    try {
      for await (const page of client.paginate<{ customers: { pageInfo: Q_PageInfo; nodes: SCustomer[] } }, SCustomer>(Q.CUSTOMERS_QUERY, { first: 100, q }, (r) => r.customers)) {
        for (const c of page) {
          run.processed++;
          try {
            const res = await upsertCustomer(c);
            res.created ? run.created++ : run.updated++;
            await run.resolveErrors(c.id);
          } catch (err) {
            await run.recordError(c.id, err);
          }
          const u = new Date(c.updatedAt);
          if (!maxSeen || u > maxSeen) maxSeen = u;
        }
      }
      await run.finish({ watermark: maxSeen });
    } catch (err) {
      await run.finish({ error: err, watermark: maxSeen });
      throw err;
    }
    return run;
  });
}

export async function syncCustomerById(shopifyCustomerId: string) {
  const client = await requireShopifyClient();
  const data = await client.request<{ customer: SCustomer | null }>(Q.CUSTOMER_BY_ID_QUERY, { id: shopifyCustomerId });
  if (!data.customer) {
    await db().update(schema.customers).set({ accountState: "DELETED", updatedAt: new Date() }).where(eq(schema.customers.shopifyId, shopifyCustomerId));
    return null;
  }
  return (await upsertCustomer(data.customer)).id;
}

/* ───────────────────────────── Orders ───────────────────────────── */

/** Fetches the parts of an order that did not fit in the main query (rare). */
async function completeOrder(client: ShopifyClient, o: SOrder) {
  let lineItems = o.lineItems.nodes;
  if (o.lineItems.pageInfo.hasNextPage) {
    let after = o.lineItems.pageInfo.endCursor;
    for (;;) {
      const r = await client.request<{ order: { lineItems: { pageInfo: Q_PageInfo; nodes: SLineItem[] } } }>(Q.ORDER_MORE_LINE_ITEMS_QUERY, { id: o.id, first: 50, after });
      lineItems = lineItems.concat(r.order.lineItems.nodes);
      if (!r.order.lineItems.pageInfo.hasNextPage) break;
      after = r.order.lineItems.pageInfo.endCursor;
    }
  }
  let refunds = o.refunds;
  let fulfillments = o.fulfillments;
  let transactions = o.transactions;
  const refundsTruncated = refunds.length >= 3 || refunds.some((r) => r.refundLineItems.pageInfo.hasNextPage);
  const fulfillmentsTruncated = fulfillments.length >= 3 || fulfillments.some((f) => f.fulfillmentLineItems.pageInfo.hasNextPage);
  if (refundsTruncated || fulfillmentsTruncated || transactions.length >= 10) {
    const ids = await client.request<{ order: { refunds: { id: string }[]; fulfillments: { id: string }[]; transactions: STransaction[] } }>(Q.ORDER_CHILD_IDS_QUERY, { id: o.id });
    transactions = ids.order.transactions;
    if (refundsTruncated) {
      refunds = [];
      for (const { id } of ids.order.refunds) {
        const r = await client.request<{ refund: SRefund | null }>(Q.REFUND_BY_ID_QUERY, { id });
        if (r.refund) refunds.push(r.refund);
      }
    }
    if (fulfillmentsTruncated) {
      fulfillments = [];
      for (const { id } of ids.order.fulfillments) {
        const f = await client.request<{ fulfillment: SFulfillment | null }>(Q.FULFILLMENT_BY_ID_QUERY, { id });
        if (f.fulfillment) fulfillments.push(f.fulfillment);
      }
    }
  }
  return { lineItems, refunds, fulfillments, transactions };
}

async function ensureCustomer(client: ShopifyClient, shopifyCustomerId: string | null): Promise<string | null> {
  if (!shopifyCustomerId) return null;
  const [row] = await db().select({ id: schema.customers.id }).from(schema.customers).where(eq(schema.customers.shopifyId, shopifyCustomerId)).limit(1);
  if (row) return row.id;
  const data = await client.request<{ customer: SCustomer | null }>(Q.CUSTOMER_BY_ID_QUERY, { id: shopifyCustomerId });
  return data.customer ? (await upsertCustomer(data.customer)).id : null;
}

export type UpsertOrderResult = { id: string; created: boolean; warnings: string[]; postingError?: string };

export async function upsertOrder(client: ShopifyClient, o: SOrder): Promise<UpsertOrderResult> {
  const parts = await completeOrder(client, o);
  const customerId = await ensureCustomer(client, o.customer?.id ?? null);
  const calc = computeOrder(o, parts.lineItems, parts.refunds, parts.transactions);
  const attr = attribution(o);
  const [accounting, syncSettings] = await Promise.all([getSettings("accounting"), getSettings("sync")]);
  const whMap = await warehouseMap();

  // Unit cost & product lookups
  const variantGids = calc.lines.map((l) => l.variantShopifyId).filter((x): x is string => !!x);
  const productGids = calc.lines.map((l) => l.productShopifyId).filter((x): x is string => !!x);
  const variantRows = variantGids.length
    ? await db().select({ id: schema.variants.id, shopifyId: schema.variants.shopifyId, tracked: schema.variants.tracked }).from(schema.variants).where(inArray(schema.variants.shopifyId, variantGids))
    : [];
  const productRows = productGids.length ? await db().select({ id: schema.products.id, shopifyId: schema.products.shopifyId }).from(schema.products).where(inArray(schema.products.shopifyId, productGids)) : [];
  const variantByGid = new Map(variantRows.map((v) => [v.shopifyId!, v]));
  const productByGid = new Map(productRows.map((p) => [p.shopifyId!, p.id]));

  let postingError: string | undefined;
  const result = await db().transaction(async (tx) => {
    const [existing] = await tx.select({ id: schema.orders.id }).from(schema.orders).where(eq(schema.orders.shopifyId, o.id)).limit(1);
    const existingLines = existing
      ? await tx.select({ shopifyId: schema.orderLines.shopifyId, unitCost: schema.orderLines.unitCost, costSource: schema.orderLines.costSource }).from(schema.orderLines).where(eq(schema.orderLines.orderId, existing.id))
      : [];
    const costByLine = new Map(existingLines.map((l) => [l.shopifyId!, l]));

    // COGS: keep the unit cost captured at first import so historical margins don't drift.
    const lineRows: (typeof schema.orderLines.$inferInsert)[] = [];
    let cogsSen = 0;
    for (const l of calc.lines) {
      const variant = l.variantShopifyId ? variantByGid.get(l.variantShopifyId) : undefined;
      const prior = costByLine.get(l.shopifyId);
      let unitCost: number | null = prior?.unitCost != null ? Number(prior.unitCost) : null;
      let costSource = prior?.costSource ?? "missing";
      if (unitCost == null && variant) {
        const c = await currentUnitCost(tx, variant.id);
        unitCost = c.cost;
        costSource = c.source;
      }
      const cogs = unitCost != null ? Math.round(unitCost * 100 * l.quantity) : 0;
      cogsSen += cogs;
      lineRows.push({
        orderId: "", // set below
        shopifyId: l.shopifyId,
        variantId: variant?.id ?? null,
        productId: l.productShopifyId ? (productByGid.get(l.productShopifyId) ?? null) : null,
        sku: l.sku,
        title: l.title,
        variantTitle: l.variantTitle,
        quantity: l.quantity,
        currentQuantity: l.currentQuantity,
        unitPrice: fromSen(l.unitPrice),
        grossAmount: fromSen(l.gross),
        discountAmount: fromSen(l.discount),
        netAmount: fromSen(l.net),
        taxAmount: fromSen(l.tax),
        unitCost: unitCost == null ? null : unitCost.toFixed(4),
        costSource: costSource as "erp_avg_cost" | "shopify_unit_cost" | "missing",
        cogsAmount: fromSen(cogs),
      });
    }

    // Estimated gateway fee (management only) when Shopify reports no actual fee.
    let feesEstimated = 0;
    if (calc.feesActual === 0 && calc.captured > 0) {
      const gateways = [...new Set(calc.transactions.filter((t) => t.status === "SUCCESS" && (t.kind === "SALE" || t.kind === "CAPTURE")).map((t) => t.gateway ?? ""))];
      const rules = gateways.length ? await tx.select().from(schema.gatewayFeeRules).where(inArray(schema.gatewayFeeRules.gateway, gateways)) : [];
      for (const t of calc.transactions) {
        if (t.status !== "SUCCESS" || (t.kind !== "SALE" && t.kind !== "CAPTURE")) continue;
        const rule = rules.find((r) => r.gateway === t.gateway);
        if (rule) feesEstimated += Math.round(t.amount * Number(rule.percent)) + toSen(rule.fixedFee);
      }
    }

    const orderValues = {
      shopifyId: o.id,
      orderNumber: o.name,
      channel: channelFor(o.sourceName),
      sourceName: o.sourceName,
      customerId,
      email: o.email,
      processedAt: new Date(o.processedAt),
      createdAtSource: new Date(o.createdAt),
      updatedAtSource: new Date(o.updatedAt),
      cancelledAt: d(o.cancelledAt),
      cancelReason: o.cancelReason,
      closedAt: d(o.closedAt),
      test: o.test,
      isExcluded: calc.isExcluded,
      excludedReason: calc.excludedReason,
      financialStatus: o.displayFinancialStatus,
      fulfillmentStatus: o.displayFulfillmentStatus,
      returnStatus: o.returnStatus,
      currency: o.currencyCode,
      taxesIncluded: o.taxesIncluded,
      subtotal: o.subtotalPriceSet.shopMoney.amount,
      totalDiscounts: o.totalDiscountsSet.shopMoney.amount,
      totalShipping: o.totalShippingPriceSet.shopMoney.amount,
      totalTax: o.totalTaxSet.shopMoney.amount,
      totalPrice: o.totalPriceSet.shopMoney.amount,
      totalRefunded: o.totalRefundedSet.shopMoney.amount,
      currentTotal: o.currentTotalPriceSet.shopMoney.amount,
      grossSales: fromSen(calc.gross),
      discountAmount: fromSen(calc.discount),
      netSales: fromSen(calc.net),
      shippingIncome: fromSen(calc.shippingIncome),
      giftCardSales: fromSen(calc.giftCardSold),
      cogs: fromSen(cogsSen),
      gatewayFeesActual: fromSen(calc.feesActual),
      gatewayFeesEstimated: fromSen(feesEstimated),
      amountReceived: fromSen(calc.amountReceived),
      paymentGateways: o.paymentGatewayNames,
      discountCodes: o.discountCodes.map((c) => c.toUpperCase()),
      tags: o.tags,
      note: o.note,
      shipCity: o.shippingAddress?.city ?? null,
      shipState: o.shippingAddress?.province ?? null,
      shipCountry: o.shippingAddress?.country ?? null,
      shipCountryCode: o.shippingAddress?.countryCodeV2 ?? null,
      shipPostcode: o.shippingAddress?.zip ?? null,
      ...attr,
      raw: { warnings: calc.warnings },
      syncedAt: new Date(),
    };

    let orderId: string;
    if (existing) {
      await tx.update(schema.orders).set({ ...orderValues, updatedAt: new Date() }).where(eq(schema.orders.id, existing.id));
      orderId = existing.id;
    } else {
      const [row] = await tx.insert(schema.orders).values(orderValues).returning({ id: schema.orders.id });
      orderId = row.id;
    }

    // Lines (keyed by Shopify line item id)
    const lineIdByGid = new Map<string, { id: string; variantId: string | null; unitCost: number | null }>();
    for (const row of lineRows) {
      row.orderId = orderId;
      const [saved] = await tx
        .insert(schema.orderLines)
        .values(row)
        .onConflictDoUpdate({ target: schema.orderLines.shopifyId, set: { ...row, orderId } })
        .returning({ id: schema.orderLines.id });
      lineIdByGid.set(row.shopifyId!, { id: saved.id, variantId: row.variantId ?? null, unitCost: row.unitCost == null ? null : Number(row.unitCost) });
    }

    // Tax & shipping lines (no stable ids → replace)
    await tx.delete(schema.orderTaxLines).where(eq(schema.orderTaxLines.orderId, orderId));
    if (o.taxLines.length) {
      await tx.insert(schema.orderTaxLines).values(o.taxLines.map((t) => ({ orderId, title: t.title, rate: t.rate == null ? null : String(t.rate), amount: t.priceSet.shopMoney.amount })));
    }
    await tx.delete(schema.orderShippingLines).where(eq(schema.orderShippingLines.orderId, orderId));
    if (o.shippingLines.nodes.length) {
      await tx.insert(schema.orderShippingLines).values(
        o.shippingLines.nodes.map((s) => ({ orderId, title: s.title, code: s.code, originalPrice: s.originalPriceSet.shopMoney.amount, discountedPrice: s.discountedPriceSet.shopMoney.amount })),
      );
    }

    // Transactions
    for (const t of calc.transactions) {
      const values = { orderId, shopifyId: t.shopifyId, kind: t.kind, status: t.status, gateway: t.gateway, amount: fromSen(t.amount), fee: fromSen(t.fee), processedAt: d(t.processedAt) };
      await tx.insert(schema.orderTransactions).values(values).onConflictDoUpdate({ target: schema.orderTransactions.shopifyId, set: values });
    }

    // Refunds (+ return movements for restocked, fulfilled items)
    for (const r of calc.refunds) {
      let cogsReversed = 0;
      if (!calc.isExcluded) {
        for (const rl of r.lines) {
          const line = rl.lineShopifyId ? lineIdByGid.get(rl.lineShopifyId) : undefined;
          if (rl.restocked && line?.unitCost != null) cogsReversed += Math.round(line.unitCost * 100 * rl.quantity);
        }
      }
      const values = {
        orderId,
        shopifyId: r.shopifyId,
        refundedAt: new Date(r.refundedAt),
        note: r.note,
        totalRefunded: fromSen(r.totalRefunded),
        returnsAmount: fromSen(r.returnsAmount),
        shippingRefunded: fromSen(r.shippingRefunded),
        taxRefunded: fromSen(r.taxRefunded),
        giftCardRefunded: fromSen(r.giftCardRefunded),
        cogsReversed: fromSen(cogsReversed),
      };
      const [saved] = await tx.insert(schema.orderRefunds).values(values).onConflictDoUpdate({ target: schema.orderRefunds.shopifyId, set: values }).returning({ id: schema.orderRefunds.id });
      await tx.delete(schema.orderRefundLines).where(eq(schema.orderRefundLines.refundId, saved.id));
      for (const rl of r.lines) {
        const line = rl.lineShopifyId ? lineIdByGid.get(rl.lineShopifyId) : undefined;
        await tx.insert(schema.orderRefundLines).values({
          refundId: saved.id,
          orderLineId: line?.id ?? null,
          quantity: rl.quantity,
          restockType: rl.restockType,
          subtotal: fromSen(rl.subtotal),
          taxAmount: fromSen(rl.tax),
        });
        // RETURN restocks put units back on the shelf (on-hand +). CANCEL restocks of unfulfilled items don't change on-hand.
        const whId = rl.locationShopifyId ? whMap.get(rl.locationShopifyId) : undefined;
        if (rl.restockType === "RETURN" && line?.variantId && whId) {
          const mv = await recordMovement(tx, {
            variantId: line.variantId,
            warehouseId: whId,
            type: "return",
            quantity: rl.quantity,
            unitCost: line.unitCost,
            date: new Date(r.refundedAt),
            referenceType: "refund",
            referenceId: r.shopifyId,
            referenceNo: o.name,
            source: "shopify",
            idempotencyKey: `refund:${r.shopifyId}:${rl.lineShopifyId}`,
            allowNegative: true,
          });
          if (mv) await addLayer(tx, { variantId: line.variantId, quantity: rl.quantity, unitCost: line.unitCost, receivedAt: new Date(r.refundedAt), sourceType: "return", sourceId: r.shopifyId });
        }
      }
    }

    // Fulfillments (+ sale movements: Shopify reduces on-hand when items are fulfilled)
    for (const f of parts.fulfillments) {
      const tracking = f.trackingInfo[0];
      const values = {
        orderId,
        shopifyId: f.id,
        status: f.status,
        trackingCompany: tracking?.company ?? null,
        trackingNumber: tracking?.number ?? null,
        trackingUrl: tracking?.url ?? null,
        createdAtSource: new Date(f.createdAt),
        updatedAtSource: new Date(f.updatedAt),
      };
      await tx.insert(schema.fulfillments).values(values).onConflictDoUpdate({ target: schema.fulfillments.shopifyId, set: values });
      const whId = f.location ? whMap.get(f.location.id) : undefined;
      if (!whId) continue;
      for (const fl of f.fulfillmentLineItems.nodes) {
        const line = fl.lineItem ? lineIdByGid.get(fl.lineItem.id) : undefined;
        const variant = line?.variantId ? variantRows.find((v) => v.id === line.variantId) : undefined;
        if (!line?.variantId || !variant?.tracked) continue;
        if (f.status === "SUCCESS" || f.status === "OPEN" || f.status === "PENDING") {
          const mv = await recordMovement(tx, {
            variantId: line.variantId,
            warehouseId: whId,
            type: "sale",
            quantity: -fl.quantity,
            unitCost: line.unitCost,
            date: new Date(f.createdAt),
            referenceType: "order",
            referenceId: orderId,
            referenceNo: o.name,
            source: "shopify",
            idempotencyKey: `fulfillment:${f.id}:${fl.lineItem!.id}`,
            allowNegative: true,
          });
          if (mv) await consumeLayers(tx, line.variantId, fl.quantity);
        } else if (f.status === "CANCELLED") {
          const [sold] = await tx
            .select({ id: schema.stockMovements.id })
            .from(schema.stockMovements)
            .where(eq(schema.stockMovements.idempotencyKey, `fulfillment:${f.id}:${fl.lineItem!.id}`))
            .limit(1);
          if (sold) {
            await recordMovement(tx, {
              variantId: line.variantId,
              warehouseId: whId,
              type: "return",
              quantity: fl.quantity,
              unitCost: line.unitCost,
              date: new Date(f.updatedAt),
              referenceType: "order",
              referenceId: orderId,
              referenceNo: o.name,
              note: "Fulfillment cancelled",
              source: "shopify",
              idempotencyKey: `fulfillment-cancel:${f.id}:${fl.lineItem!.id}`,
              allowNegative: true,
            });
            await addLayer(tx, { variantId: line.variantId, quantity: fl.quantity, unitCost: line.unitCost, receivedAt: new Date(f.updatedAt), sourceType: "return", sourceId: f.id });
          }
        }
      }
    }

    if (accounting.autoPostShopify) {
      try {
        await tx.transaction((sp) => postShopifyOrder(sp, orderId));
      } catch (err) {
        postingError = err instanceof Error ? err.message : String(err);
        logger.warn("shopify.order_posting_failed", { order: o.name, error: postingError });
      }
    }

    if (!existing && syncSettings.notifyNewOrders && !o.test && Date.now() - new Date(o.processedAt).getTime() < 2 * 86_400_000) {
      await notify(
        {
          type: "new_order",
          title: `New order ${o.name} — RM ${o.totalPriceSet.shopMoney.amount}`,
          body: o.displayFinancialStatus ? `Payment: ${o.displayFinancialStatus.toLowerCase().replace(/_/g, " ")}` : undefined,
          entityType: "order",
          entityId: orderId,
          permission: "orders.view",
          dedupeKey: `new_order:${o.id}`,
        },
        tx,
      );
    }
    return { id: orderId, created: !existing };
  });
  return { ...result, warnings: calc.warnings, postingError };
}

export async function syncOrders(opts: { trigger: Trigger; userId?: string | null; full?: boolean; since?: Date }) {
  const client = await requireShopifyClient();
  return withSyncLock("shopify:orders", async () => {
    const run = await SyncRun.start("shopify", "orders", opts.trigger, opts.userId);
    const watermark = opts.full ? (opts.since ?? null) : await getWatermark("shopify", "orders");
    const q = watermark ? `updated_at:>=${searchTime(isoMinus(watermark, OVERLAP_MINUTES))}` : null;
    let maxSeen: Date | null = opts.full ? null : watermark;
    const warnings: string[] = [];
    try {
      // One order per page keeps the requested query cost under Shopify's 1,000-point limit.
      for await (const page of client.paginate<{ orders: { pageInfo: Q_PageInfo; nodes: SOrder[] } }, SOrder>(Q.ORDERS_QUERY, { first: 1, q }, (r) => r.orders)) {
        for (const o of page) {
          run.processed++;
          try {
            const res = await upsertOrder(client, o);
            res.created ? run.created++ : run.updated++;
            if (res.warnings.length) warnings.push(`${o.name}: ${res.warnings.join("; ")}`);
            if (res.postingError) await run.recordError(o.id, new Error(`Ledger posting failed: ${res.postingError}`), { order: o.name });
            else await run.resolveErrors(o.id);
          } catch (err) {
            await run.recordError(o.id, err, { order: o.name });
          }
          const u = new Date(o.updatedAt);
          if (!maxSeen || u > maxSeen) maxSeen = u;
        }
      }
      run.details.warnings = warnings.slice(0, 50);
      await run.finish({ watermark: maxSeen });
    } catch (err) {
      await run.finish({ error: err, watermark: maxSeen });
      throw err;
    }
    return run;
  });
}

export async function syncOrderById(shopifyOrderId: string) {
  const client = await requireShopifyClient();
  const data = await client.request<{ order: SOrder | null }>(Q.ORDER_BY_ID_QUERY, { id: shopifyOrderId });
  if (!data.order) {
    // orders/delete: keep the record for audit but exclude it from reporting.
    await db().update(schema.orders).set({ isExcluded: true, excludedReason: "Deleted in Shopify", updatedAt: new Date() }).where(eq(schema.orders.shopifyId, shopifyOrderId));
    const [row] = await db().select({ id: schema.orders.id }).from(schema.orders).where(eq(schema.orders.shopifyId, shopifyOrderId)).limit(1);
    if (row) await db().transaction((tx) => postShopifyOrder(tx, row.id));
    return null;
  }
  return upsertOrder(client, data.order);
}

/* ───────────────────────────── Inventory ───────────────────────────── */

async function variantByInventoryItem() {
  const rows = await db()
    .select({ id: schema.variants.id, item: schema.variants.shopifyInventoryItemId, createdAtSource: schema.variants.createdAtSource })
    .from(schema.variants);
  return new Map(rows.filter((r) => r.item).map((r) => [r.item!, r]));
}

async function applyLevels(levels: SInventoryLevel[], whMap: Map<string, string>, vMap: Awaited<ReturnType<typeof variantByInventoryItem>>, run?: SyncRun) {
  let changed = 0;
  const unknown: string[] = [];
  for (const lvl of levels) {
    const variant = vMap.get(lvl.item.id);
    const warehouseId = whMap.get(lvl.location.id);
    if (!variant || !warehouseId) {
      unknown.push(lvl.item.id);
      continue;
    }
    try {
      const res = await db().transaction((tx) =>
        applyShopifyLevel(tx, {
          variantId: variant.id,
          warehouseId,
          q: quantities(lvl.quantities),
          updatedAt: new Date(lvl.updatedAt),
          inventoryItemId: lvl.item.id,
          locationId: lvl.location.id,
          firstSeenAt: variant.createdAtSource,
        }),
      );
      if (res.changed) changed++;
    } catch (err) {
      if (run) await run.recordError(lvl.item.id, err, { location: lvl.location.id });
      else throw err;
    }
  }
  return { changed, unknown };
}

export async function syncInventory(opts: { trigger: Trigger; userId?: string | null; full?: boolean }) {
  const client = await requireShopifyClient();
  return withSyncLock("shopify:inventory", async () => {
    const run = await SyncRun.start("shopify", "inventory", opts.trigger, opts.userId);
    const watermark = opts.full ? null : await getWatermark("shopify", "inventory");
    const q = watermark ? `updated_at:>=${searchTime(isoMinus(watermark, OVERLAP_MINUTES))}` : null;
    let maxSeen: Date | null = watermark;
    try {
      await syncLocations(client);
      const whMap = await warehouseMap();
      const vMap = await variantByInventoryItem();
      const unknownItems = new Set<string>();
      for (const [locationId] of whMap) {
        for await (const page of client.paginate<{ location: { inventoryLevels: { pageInfo: Q_PageInfo; nodes: SInventoryLevel[] } } | null }, SInventoryLevel>(
          Q.LOCATION_LEVELS_QUERY,
          { locationId, first: 100, q },
          (r) => r.location?.inventoryLevels,
        )) {
          run.processed += page.length;
          const res = await applyLevels(page, whMap, vMap, run);
          run.updated += res.changed;
          res.unknown.forEach((u) => unknownItems.add(u));
          for (const l of page) {
            const u = new Date(l.updatedAt);
            if (!maxSeen || u > maxSeen) maxSeen = u;
          }
        }
      }
      run.details.unknownInventoryItems = unknownItems.size;
      await run.finish({ watermark: maxSeen });
      await checkLowStock();
    } catch (err) {
      await run.finish({ error: err, watermark: maxSeen });
      throw err;
    }
    return run;
  });
}

/** Webhook inventory_levels/update → re-read the item's levels from Shopify (never trust the payload alone). */
export async function refreshInventoryItem(inventoryItemGid: string) {
  const client = await requireShopifyClient();
  const data = await client.request<{ inventoryItem: { id: string; tracked: boolean; unitCost: { amount: string } | null; variants: { nodes: { id: string }[] }; inventoryLevels: { nodes: SInventoryLevel[] } } | null }>(
    Q.INVENTORY_ITEM_LEVELS_QUERY,
    { id: inventoryItemGid },
  );
  if (!data.inventoryItem) return { changed: 0 };
  await db()
    .update(schema.variants)
    .set({ tracked: data.inventoryItem.tracked, shopifyUnitCost: data.inventoryItem.unitCost?.amount ?? null, updatedAt: new Date() })
    .where(eq(schema.variants.shopifyInventoryItemId, inventoryItemGid));
  const res = await applyLevels(data.inventoryItem.inventoryLevels.nodes, await warehouseMap(), await variantByInventoryItem());
  await checkLowStock();
  return res;
}

/* ───────────────────────────── Low-stock alerts ───────────────────────────── */

export async function checkLowStock() {
  const inv = await getSettings("inventory");
  const rows = await db().execute<{ id: string; title: string; product: string; sku: string | null; available: number; reorder_point: number }>(sql`
    SELECT v.id, v.title, p.title AS product, v.sku,
           COALESCE(SUM(sl.available), 0)::int AS available,
           COALESCE(v.reorder_point, ${inv.defaultReorderPoint})::int AS reorder_point
    FROM variants v
    JOIN products p ON p.id = v.product_id
    LEFT JOIN stock_levels sl ON sl.variant_id = v.id
    WHERE v.deleted_at IS NULL AND p.deleted_at IS NULL AND v.tracked AND p.status = 'ACTIVE' AND v.status = 'active'
    GROUP BY v.id, p.title
    HAVING COALESCE(SUM(sl.available), 0) <= COALESCE(v.reorder_point, ${inv.defaultReorderPoint})`);
  const today = localDate();
  for (const r of rows.rows) {
    await notify({
      type: "low_stock",
      severity: r.available <= 0 ? "critical" : "warning",
      title: `${r.available <= 0 ? "Out of stock" : "Low stock"}: ${r.product} — ${r.title}`,
      body: `${r.available} available (reorder point ${r.reorder_point})${r.sku ? ` · SKU ${r.sku}` : ""}`,
      entityType: "variant",
      entityId: r.id,
      permission: "inventory.view",
      dedupeKey: `low_stock:${r.id}:${today}`,
    });
  }
  return rows.rows.length;
}

/* ───────────────────────────── Orchestration ───────────────────────────── */

export type ShopifyResource = "products" | "customers" | "orders" | "inventory";
export const SHOPIFY_RESOURCES: ShopifyResource[] = ["products", "customers", "orders", "inventory"];

/** Runs the resources in dependency order: catalogue → customers → orders → inventory (after sales are recorded). */
export async function runShopifySync(opts: { resources?: ShopifyResource[]; trigger: Trigger; userId?: string | null; full?: boolean }) {
  const resources = opts.resources ?? SHOPIFY_RESOURCES;
  const out: Record<string, string> = {};
  for (const r of SHOPIFY_RESOURCES) {
    if (!resources.includes(r)) continue;
    try {
      const fn = { products: syncProducts, customers: syncCustomers, orders: syncOrders, inventory: syncInventory }[r];
      const res = await fn({ trigger: opts.trigger, userId: opts.userId, full: opts.full });
      out[r] = res === "locked" ? "already running" : "done";
    } catch (err) {
      out[r] = `failed: ${err instanceof Error ? err.message : String(err)}`;
    }
  }
  return out;
}

/** Retries one failed record from the sync error log. */
export async function retrySyncError(errorId: number) {
  const [e] = await db().select().from(schema.syncErrors).where(eq(schema.syncErrors.id, errorId)).limit(1);
  if (!e || !e.externalId) throw new Error("Sync error not found or has no record id");
  await db().update(schema.syncErrors).set({ retryCount: e.retryCount + 1 }).where(eq(schema.syncErrors.id, e.id));
  const id = e.externalId;
  if (id.includes("/Order/")) await syncOrderById(id);
  else if (id.includes("/Product/")) await syncProductById(id);
  else if (id.includes("/ProductVariant/")) {
    const client = await requireShopifyClient();
    const r = await client.request<{ productVariants: { nodes: SVariant[] } }>(Q.VARIANTS_QUERY, { first: 1, q: `id:${legacyId(id)}` });
    if (r.productVariants.nodes[0]) await syncProductById(r.productVariants.nodes[0].product.id);
  } else if (id.includes("/Customer/")) await syncCustomerById(id);
  else if (id.includes("/InventoryItem/")) await refreshInventoryItem(id);
  else throw new Error("Unsupported record type for retry");
  await db().update(schema.syncErrors).set({ resolvedAt: new Date() }).where(eq(schema.syncErrors.id, e.id));
}
