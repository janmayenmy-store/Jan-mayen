/**
 * Shopify Admin API response fixtures for the integration tests.
 *
 * ORDER_1001, the catalogue and the inventory levels mirror real 2026-10 API responses (structure and amounts),
 * with personal data replaced by placeholders. ORDER_1002 is a synthetic paid → fulfilled → partially-returned
 * order built in the same shape to exercise payments, fulfilment movements, refunds and COGS reversal.
 * These fixtures are used ONLY by the test suite.
 */
import { ShopifyClient } from "@/lib/integrations/shopify/client";
import type { SCustomer, SOrder, SProduct, SVariant } from "@/lib/integrations/shopify/types";

const m = (amount: string) => ({ shopMoney: { amount } });
export const LOCATION_ID = "gid://shopify/Location/97174749315";
export const PRODUCT_ID = "gid://shopify/Product/15624922366083";
export const V_XS = "gid://shopify/ProductVariant/69039718662275";
export const V_S = "gid://shopify/ProductVariant/69039718695043";
export const ITEM_XS = "gid://shopify/InventoryItem/70806795223171";
export const ITEM_S = "gid://shopify/InventoryItem/70806795255939";
export const CUSTOMER_ID = "gid://shopify/Customer/31466353885315";

export const SHOP = {
  shop: { name: "JAN MAYEN", myshopifyDomain: "example-store.myshopify.com", currencyCode: "MYR", ianaTimezone: "Asia/Kuala_Lumpur", plan: { publicDisplayName: "Basic" } },
  locations: {
    nodes: [
      { id: LOCATION_ID, name: "Cyberjaya studio", isActive: true, fulfillsOnlineOrders: true, address: { address1: "Mutiara Ville", city: "Cyberjaya", province: "Selangor", countryCode: "MY" } },
    ],
  },
};

export const PRODUCT: SProduct = {
  id: PRODUCT_ID,
  title: "Embroidered Nyonya Kebaya Top - Sage Green",
  handle: "embroidered-nyonya-kebaya-top-sage-green",
  descriptionHtml: "<p>Lightweight Nyonya Kebaya top with floral embroidery.</p>",
  productType: "",
  vendor: "JAN MAYEN",
  status: "ACTIVE",
  tags: [],
  createdAt: "2026-12-10T08:06:30Z",
  updatedAt: "2026-12-14T08:35:34Z",
  category: { fullName: "Apparel & Accessories > Clothing > Clothing Tops > Blouses" },
  featuredMedia: { preview: { image: { url: "https://cdn.shopify.com/s/files/1/0000/0000/files/kebaya.jpg", altText: "" } } },
  media: { nodes: [{ preview: { image: { url: "https://cdn.shopify.com/s/files/1/0000/0000/files/kebaya.jpg", altText: "" } } }] },
  collections: {
    nodes: [
      { id: "gid://shopify/Collection/517897715843", title: "Nyonya Kebaya", handle: "tops" },
      { id: "gid://shopify/Collection/518248398979", title: "WOMEN", handle: "highlights" },
    ],
  },
  options: [
    { name: "Color", position: 1, values: ["Sage Green"] },
    { name: "Size", position: 2, values: ["XS", "S"] },
  ],
};

const variant = (id: string, item: string, size: string, position: number): SVariant => ({
  id,
  title: `Sage Green / ${size}`,
  sku: null, // the live store has no SKUs yet — the ERP must cope
  price: "110.00",
  compareAtPrice: "170.00",
  position,
  taxable: true,
  createdAt: "2026-12-10T08:06:30Z",
  updatedAt: "2026-12-14T08:35:34Z",
  product: { id: PRODUCT_ID },
  barcodes: { nodes: [] },
  media: { nodes: [{ preview: { image: { url: "https://cdn.shopify.com/s/files/1/0000/0000/files/kebaya.jpg" } } }] },
  selectedOptions: [
    { name: "Color", value: "Sage Green" },
    { name: "Size", value: size },
  ],
  inventoryItem: { id: item, tracked: true, unitCost: { amount: "60.0", currencyCode: "MYR" }, measurement: { weight: { value: 0.3, unit: "KILOGRAMS" } } },
});
export const VARIANTS: SVariant[] = [variant(V_XS, ITEM_XS, "XS", 1), variant(V_S, ITEM_S, "S", 2)];

export const CUSTOMER: SCustomer = {
  id: CUSTOMER_ID,
  firstName: "Test",
  lastName: "Customer",
  createdAt: "2026-12-10T11:21:59Z",
  updatedAt: "2026-12-11T09:27:01Z",
  state: "DISABLED",
  tags: [],
  note: null,
  defaultEmailAddress: { emailAddress: "customer@example.com", marketingState: "NOT_SUBSCRIBED", marketingUpdatedAt: null },
  defaultPhoneNumber: null,
  defaultAddress: { city: "Kuala Lumpur", province: "Kuala Lumpur", countryCodeV2: "MY", country: "Malaysia", zip: "62250" },
};

const baseOrder = {
  returns: { nodes: [] },
  currencyCode: "MYR",
  taxesIncluded: true,
  sourceName: "web",
  tags: [],
  note: null,
  email: "customer@example.com",
  customer: { id: CUSTOMER_ID },
  totalTaxSet: m("0.0"),
  discountCodes: [],
  taxLines: [],
  shippingAddress: { city: "Kuala Lumpur", province: "Kuala Lumpur", countryCodeV2: "MY", country: "Malaysia", zip: "62250" },
};

/** Real shape: placed with Bank Deposit, cancelled before payment (VOIDED), restocked with CANCEL. */
export const ORDER_1001: SOrder = {
  ...baseOrder,
  id: "gid://shopify/Order/19072065962115",
  name: "#1001",
  createdAt: "2026-12-10T11:22:00Z",
  processedAt: "2026-12-10T11:21:58Z",
  updatedAt: "2026-12-10T11:22:50Z",
  cancelledAt: "2026-12-10T11:22:50Z",
  cancelReason: "CUSTOMER",
  closedAt: "2026-12-10T11:22:50Z",
  test: false,
  displayFinancialStatus: "VOIDED",
  displayFulfillmentStatus: "FULFILLMENT_NOT_REQUIRED",
  returnStatus: "NO_RETURN",
  paymentGatewayNames: ["Bank Deposit"],
  subtotalPriceSet: m("218.0"),
  totalPriceSet: m("218.0"),
  totalDiscountsSet: m("2.0"),
  totalShippingPriceSet: m("2.0"),
  totalRefundedSet: m("0.0"),
  currentTotalPriceSet: m("0.0"),
  shippingLines: { nodes: [{ title: "Shipping Promo", code: "Shipping Promo", originalPriceSet: m("2.0"), discountedPriceSet: m("0.0") }] },
  lineItems: {
    pageInfo: { hasNextPage: false, endCursor: null },
    nodes: [
      {
        id: "gid://shopify/LineItem/51044785324163",
        sku: null,
        name: "Embroidered Nyonya Kebaya Top - Sage Green - Sage Green / XS",
        title: "Embroidered Nyonya Kebaya Top - Sage Green",
        variantTitle: "Sage Green / XS",
        quantity: 2,
        currentQuantity: 0,
        isGiftCard: false,
        variant: { id: V_XS },
        product: { id: PRODUCT_ID },
        originalUnitPriceSet: m("109.0"),
        discountedUnitPriceAfterAllDiscountsSet: m("109.0"),
        taxLines: [],
      },
    ],
  },
  refunds: [
    {
      id: "gid://shopify/Refund/1121868447875",
      createdAt: "2026-12-10T11:22:49Z",
      note: "Order canceled",
      totalRefundedSet: m("0.0"),
      refundLineItems: {
        pageInfo: { hasNextPage: false, endCursor: null },
        nodes: [{ lineItem: { id: "gid://shopify/LineItem/51044785324163" }, quantity: 2, restockType: "CANCEL", location: { id: LOCATION_ID }, subtotalSet: m("218.0"), totalTaxSet: m("0.0") }],
      },
      refundShippingLines: { nodes: [] },
    },
  ],
  transactions: [
    { id: "gid://shopify/OrderTransaction/21002241704067", kind: "SALE", status: "PENDING", gateway: "Bank Deposit", processedAt: "2026-12-10T11:21:59Z", amountSet: m("218.0"), fees: [] },
    { id: "gid://shopify/OrderTransaction/21002242326659", kind: "VOID", status: "SUCCESS", gateway: "Bank Deposit", processedAt: "2026-12-10T11:22:49Z", amountSet: m("0.0"), fees: [] },
  ],
  fulfillments: [],
  customerJourneySummary: {
    firstVisit: { source: "direct", referrerUrl: null, landingPage: "https://example-store.myshopify.com/", utmParameters: null },
    lastVisit: { source: "instagram", referrerUrl: null, landingPage: "https://example-store.myshopify.com/products/kebaya?utm_source=Instagram&utm_medium=social&utm_campaign=raya-2026", utmParameters: null },
  },
};

/**
 * Synthetic: 2 × XS (RM 110 each) with a RM 20 order discount, RM 8 shipping, paid by Bank Deposit,
 * fulfilled, then 1 unit returned and refunded (RM 100 = 110 − 10 allocated discount) and restocked.
 */
export const ORDER_1002: SOrder = {
  ...baseOrder,
  id: "gid://shopify/Order/19072065962999",
  name: "#1002",
  createdAt: "2026-12-12T03:00:00Z",
  processedAt: "2026-12-12T03:00:00Z",
  updatedAt: "2026-12-15T05:00:00Z",
  cancelledAt: null,
  cancelReason: null,
  closedAt: null,
  test: false,
  displayFinancialStatus: "PARTIALLY_REFUNDED",
  displayFulfillmentStatus: "FULFILLED",
  returnStatus: "RETURNED",
  paymentGatewayNames: ["Bank Deposit"],
  discountCodes: ["RAYA20"],
  subtotalPriceSet: m("200.0"),
  totalPriceSet: m("208.0"),
  totalDiscountsSet: m("20.0"),
  totalShippingPriceSet: m("8.0"),
  totalRefundedSet: m("100.0"),
  currentTotalPriceSet: m("108.0"),
  shippingLines: { nodes: [{ title: "Standard", code: "STD", originalPriceSet: m("8.0"), discountedPriceSet: m("8.0") }] },
  lineItems: {
    pageInfo: { hasNextPage: false, endCursor: null },
    nodes: [
      {
        id: "gid://shopify/LineItem/51044785329999",
        sku: null,
        name: "Embroidered Nyonya Kebaya Top - Sage Green - Sage Green / XS",
        title: "Embroidered Nyonya Kebaya Top - Sage Green",
        variantTitle: "Sage Green / XS",
        quantity: 2,
        currentQuantity: 1,
        isGiftCard: false,
        variant: { id: V_XS },
        product: { id: PRODUCT_ID },
        originalUnitPriceSet: m("110.0"),
        discountedUnitPriceAfterAllDiscountsSet: m("100.0"),
        taxLines: [],
      },
    ],
  },
  refunds: [
    {
      id: "gid://shopify/Refund/1121868449999",
      createdAt: "2026-12-15T05:00:00Z",
      note: "Size exchange not available",
      totalRefundedSet: m("100.0"),
      refundLineItems: {
        pageInfo: { hasNextPage: false, endCursor: null },
        nodes: [{ lineItem: { id: "gid://shopify/LineItem/51044785329999" }, quantity: 1, restockType: "RETURN", location: { id: LOCATION_ID }, subtotalSet: m("100.0"), totalTaxSet: m("0.0") }],
      },
      refundShippingLines: { nodes: [] },
    },
  ],
  transactions: [
    { id: "gid://shopify/OrderTransaction/21002241709991", kind: "SALE", status: "SUCCESS", gateway: "Bank Deposit", processedAt: "2026-12-12T04:00:00Z", amountSet: m("208.0"), fees: [] },
    { id: "gid://shopify/OrderTransaction/21002241709992", kind: "REFUND", status: "SUCCESS", gateway: "Bank Deposit", processedAt: "2026-12-15T05:00:00Z", amountSet: m("100.0"), fees: [] },
  ],
  fulfillments: [
    {
      id: "gid://shopify/Fulfillment/7000000000001",
      status: "SUCCESS",
      createdAt: "2026-12-13T02:00:00Z",
      updatedAt: "2026-12-13T02:00:00Z",
      location: { id: LOCATION_ID },
      trackingInfo: [{ company: "J&T Express", number: "JT0000000001", url: null }],
      fulfillmentLineItems: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [{ lineItem: { id: "gid://shopify/LineItem/51044785329999" }, quantity: 2 }] },
    },
  ],
  customerJourneySummary: { firstVisit: null, lastVisit: { source: "instagram", referrerUrl: null, landingPage: null, utmParameters: { campaign: "Raya-2026", content: null, medium: "social", source: "instagram", term: null } } },
};

export function levels(onHand: { [item: string]: number }, updatedAt: string) {
  return Object.entries(onHand).map(([item, q]) => ({
    updatedAt,
    location: { id: LOCATION_ID },
    item: { id: item },
    quantities: [
      { name: "available", quantity: q },
      { name: "on_hand", quantity: q },
      { name: "committed", quantity: 0 },
      { name: "reserved", quantity: 0 },
      { name: "damaged", quantity: 0 },
      { name: "incoming", quantity: 0 },
    ],
  }));
}

type Handler = (variables: Record<string, unknown>) => unknown;

/** Stand-in client: answers each GraphQL operation (by operation name) from the fixtures above. */
export class FakeShopifyClient extends ShopifyClient {
  calls: { op: string; variables: Record<string, unknown> }[] = [];
  constructor(public handlers: Record<string, Handler>) {
    super({ shopDomain: "example-store.myshopify.com", adminAccessToken: "test-token", clientSecret: "test-secret" }, { persistToken: false });
  }
  override async request<T>(query: string, variables: Record<string, unknown> = {}): Promise<T> {
    const op = /(?:query|mutation)\s+(\w+)/.exec(query)?.[1] ?? "unknown";
    this.calls.push({ op, variables });
    const h = this.handlers[op];
    if (!h) throw new Error(`FakeShopifyClient: no handler for ${op}`);
    return h(variables) as T;
  }
}

export const page = <T>(nodes: T[]) => ({ pageInfo: { hasNextPage: false, endCursor: null }, nodes });
