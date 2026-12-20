/** TypeScript shapes of the Shopify GraphQL responses used by the ERP (see queries.ts). */

export type Money = { shopMoney: { amount: string } };
export type PageInfo = { hasNextPage: boolean; endCursor: string | null };
export type Connection<T> = { pageInfo: PageInfo; nodes: T[] };
type Image = { url: string; altText?: string | null };

export type SProduct = {
  id: string;
  title: string;
  handle: string;
  descriptionHtml: string | null;
  productType: string | null;
  vendor: string | null;
  status: "ACTIVE" | "DRAFT" | "ARCHIVED" | string;
  tags: string[];
  createdAt: string;
  updatedAt: string;
  category: { fullName: string } | null;
  featuredMedia: { preview: { image: Image | null } | null } | null;
  media: { nodes: { preview: { image: Image | null } | null }[] };
  collections: { nodes: { id: string; title: string; handle: string }[] };
  options: { name: string; position: number; values: string[] }[];
};

export type SVariant = {
  id: string;
  title: string;
  sku: string | null;
  price: string;
  compareAtPrice: string | null;
  position: number;
  taxable: boolean;
  createdAt: string;
  updatedAt: string;
  product: { id: string };
  barcodes: { nodes: { value: string }[] };
  media: { nodes: { preview: { image: { url: string } | null } | null }[] };
  selectedOptions: { name: string; value: string }[];
  inventoryItem: {
    id: string;
    tracked: boolean;
    unitCost: { amount: string; currencyCode: string } | null;
    measurement: { weight: { value: number; unit: string } | null } | null;
  } | null;
};

export type SLocation = {
  id: string;
  name: string;
  isActive: boolean;
  fulfillsOnlineOrders: boolean;
  address: { address1: string | null; city: string | null; province: string | null; countryCode: string | null } | null;
};

export type SLineItem = {
  id: string;
  sku: string | null;
  name: string;
  title: string;
  variantTitle: string | null;
  quantity: number;
  currentQuantity: number;
  /** A gift card sold on the order: money taken for later spending, not a product sale. */
  isGiftCard: boolean;
  variant: { id: string } | null;
  product: { id: string } | null;
  originalUnitPriceSet: Money;
  discountedUnitPriceAfterAllDiscountsSet: Money;
  taxLines: { rate: number | null; priceSet: Money }[];
};

export type SRefund = {
  id: string;
  createdAt: string;
  note: string | null;
  totalRefundedSet: Money;
  refundLineItems: Connection<{
    lineItem: { id: string } | null;
    quantity: number;
    restockType: "NO_RESTOCK" | "CANCEL" | "RETURN" | "LEGACY_RESTOCK" | string;
    location: { id: string } | null;
    subtotalSet: Money;
    totalTaxSet: Money;
  }>;
  refundShippingLines: { nodes: { subtotalAmountSet: Money; taxAmountSet: Money }[] };
};

/** A return on the order. Exchange items are new line items; processedQuantity > 0 once Shopify processed them. */
export type SReturn = {
  id: string;
  name: string;
  status: string;
  exchangeLineItems: { nodes: { processedQuantity: number }[] };
};

export type STransaction = {
  id: string;
  kind: "SALE" | "CAPTURE" | "AUTHORIZATION" | "VOID" | "REFUND" | "CHANGE" | "EMV_AUTHORIZATION" | "SUGGESTED_REFUND" | string;
  status: "SUCCESS" | "PENDING" | "FAILURE" | "ERROR" | "AWAITING_RESPONSE" | "UNKNOWN" | string;
  gateway: string | null;
  processedAt: string | null;
  amountSet: Money;
  fees: { amount: { amount: string } }[];
};

export type SFulfillment = {
  id: string;
  status: string;
  createdAt: string;
  updatedAt: string;
  location: { id: string } | null;
  trackingInfo: { company: string | null; number: string | null; url: string | null }[];
  fulfillmentLineItems: Connection<{ lineItem: { id: string } | null; quantity: number }>;
};

type Visit = {
  source: string | null;
  referrerUrl: string | null;
  landingPage: string | null;
  utmParameters: { campaign: string | null; content: string | null; medium: string | null; source: string | null; term: string | null } | null;
} | null;

export type SOrder = {
  id: string;
  name: string;
  createdAt: string;
  processedAt: string;
  updatedAt: string;
  cancelledAt: string | null;
  cancelReason: string | null;
  closedAt: string | null;
  test: boolean;
  displayFinancialStatus: string | null;
  displayFulfillmentStatus: string | null;
  returnStatus: string | null;
  currencyCode: string;
  taxesIncluded: boolean;
  sourceName: string | null;
  paymentGatewayNames: string[];
  tags: string[];
  note: string | null;
  email: string | null;
  customer: { id: string } | null;
  subtotalPriceSet: Money;
  totalPriceSet: Money;
  totalDiscountsSet: Money;
  totalTaxSet: Money;
  totalShippingPriceSet: Money;
  totalRefundedSet: Money;
  currentTotalPriceSet: Money;
  discountCodes: string[];
  taxLines: { title: string; rate: number | null; priceSet: Money }[];
  shippingAddress: { city: string | null; province: string | null; countryCodeV2: string | null; country: string | null; zip: string | null } | null;
  shippingLines: { nodes: { title: string | null; code: string | null; originalPriceSet: Money; discountedPriceSet: Money }[] };
  lineItems: Connection<SLineItem>;
  refunds: SRefund[];
  returns: { nodes: SReturn[] };
  transactions: STransaction[];
  fulfillments: SFulfillment[];
  customerJourneySummary: { firstVisit: Visit; lastVisit: Visit } | null;
};

export type SCustomer = {
  id: string;
  firstName: string | null;
  lastName: string | null;
  createdAt: string;
  updatedAt: string;
  state: string | null;
  tags: string[];
  note: string | null;
  defaultEmailAddress: { emailAddress: string | null; marketingState: string | null; marketingUpdatedAt: string | null } | null;
  defaultPhoneNumber: { phoneNumber: string | null } | null;
  defaultAddress: { city: string | null; province: string | null; countryCodeV2: string | null; country: string | null; zip: string | null } | null;
};

export type SInventoryLevel = {
  updatedAt: string;
  location: { id: string };
  item: { id: string };
  quantities: { name: string; quantity: number }[];
};
