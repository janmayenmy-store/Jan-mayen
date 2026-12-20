/**
 * Shopify Admin GraphQL documents (API version 2026-10).
 * Every document here was validated against the live schema. Page sizes are chosen so the
 * *requested* query cost stays under Shopify's 1,000-point single-query limit; follow-up
 * queries fetch the rare overflow (orders with >25 line items, products with >50 variants, …).
 */

export const SHOP_QUERY = /* GraphQL */ `
  query ShopInfo {
    shop {
      id
      name
      myshopifyDomain
      currencyCode
      ianaTimezone
      plan { publicDisplayName }
    }
    locations(first: 50, includeInactive: true) {
      nodes {
        id
        name
        isActive
        fulfillsOnlineOrders
        address { address1 city province countryCode }
      }
    }
  }
`;

export const PRODUCTS_QUERY = /* GraphQL */ `
  query Products($first: Int!, $after: String, $q: String) {
    products(first: $first, after: $after, query: $q, sortKey: UPDATED_AT) {
      pageInfo { hasNextPage endCursor }
      nodes { ...ProductFields }
    }
  }
  fragment ProductFields on Product {
    id
    title
    handle
    descriptionHtml
    productType
    vendor
    status
    tags
    createdAt
    updatedAt
    category { fullName }
    featuredMedia { preview { image { url altText } } }
    media(first: 5) { nodes { preview { image { url altText } } } }
    collections(first: 10) { nodes { id title handle } }
    options { name position values }
  }
`;

export const PRODUCT_BY_ID_QUERY = /* GraphQL */ `
  query ProductById($id: ID!) {
    product(id: $id) {
      id
      title
      handle
      descriptionHtml
      productType
      vendor
      status
      tags
      createdAt
      updatedAt
      category { fullName }
      featuredMedia { preview { image { url altText } } }
      media(first: 5) { nodes { preview { image { url altText } } } }
      collections(first: 10) { nodes { id title handle } }
      options { name position values }
    }
  }
`;

const VARIANT_FIELDS = /* GraphQL */ `
  fragment VariantFields on ProductVariant {
    id
    title
    sku
    price
    compareAtPrice
    position
    taxable
    createdAt
    updatedAt
    product { id }
    barcodes(first: 1) { nodes { value } }
    media(first: 1) { nodes { preview { image { url } } } }
    selectedOptions { name value }
    inventoryItem {
      id
      tracked
      unitCost { amount currencyCode }
      measurement { weight { value unit } }
    }
  }
`;

export const VARIANTS_QUERY = /* GraphQL */ `
  query Variants($first: Int!, $after: String, $q: String) {
    productVariants(first: $first, after: $after, query: $q, sortKey: ID) {
      pageInfo { hasNextPage endCursor }
      nodes { ...VariantFields }
    }
  }
  ${VARIANT_FIELDS}
`;

export const PRODUCT_IDS_QUERY = /* GraphQL */ `
  query ProductIds($first: Int!, $after: String) {
    products(first: $first, after: $after, sortKey: ID) {
      pageInfo { hasNextPage endCursor }
      nodes { id }
    }
  }
`;

const ORDER_FIELDS = /* GraphQL */ `
  fragment OrderFields on Order {
    id
    name
    createdAt
    processedAt
    updatedAt
    cancelledAt
    cancelReason
    closedAt
    test
    displayFinancialStatus
    displayFulfillmentStatus
    returnStatus
    currencyCode
    taxesIncluded
    sourceName
    paymentGatewayNames
    tags
    note
    email
    customer { id }
    subtotalPriceSet { shopMoney { amount } }
    totalPriceSet { shopMoney { amount } }
    totalDiscountsSet { shopMoney { amount } }
    totalTaxSet { shopMoney { amount } }
    totalShippingPriceSet { shopMoney { amount } }
    totalRefundedSet { shopMoney { amount } }
    currentTotalPriceSet { shopMoney { amount } }
    discountCodes
    taxLines { title rate priceSet { shopMoney { amount } } }
    shippingAddress { city province countryCodeV2 country zip }
    shippingLines(first: 3) {
      nodes {
        title
        code
        originalPriceSet { shopMoney { amount } }
        discountedPriceSet { shopMoney { amount } }
      }
    }
    lineItems(first: 25) {
      pageInfo { hasNextPage endCursor }
      nodes { ...LineItemFields }
    }
    refunds(first: 3) { ...RefundFields }
    returns(first: 5) { nodes { id name status exchangeLineItems(first: 10) { nodes { processedQuantity } } } }
    transactions(first: 10) {
      id
      kind
      status
      gateway
      processedAt
      amountSet { shopMoney { amount } }
      fees { amount { amount } }
    }
    fulfillments(first: 3) { ...FulfillmentFields }
    customerJourneySummary {
      firstVisit {
        source
        referrerUrl
        landingPage
        utmParameters { campaign content medium source term }
      }
      lastVisit {
        source
        referrerUrl
        landingPage
        utmParameters { campaign content medium source term }
      }
    }
  }
  fragment LineItemFields on LineItem {
    id
    sku
    name
    title
    variantTitle
    quantity
    currentQuantity
    isGiftCard
    variant { id }
    product { id }
    originalUnitPriceSet { shopMoney { amount } }
    discountedUnitPriceAfterAllDiscountsSet { shopMoney { amount } }
    taxLines { rate priceSet { shopMoney { amount } } }
  }
  fragment RefundFields on Refund {
    id
    createdAt
    note
    totalRefundedSet { shopMoney { amount } }
    refundLineItems(first: 10) {
      pageInfo { hasNextPage endCursor }
      nodes {
        lineItem { id }
        quantity
        restockType
        location { id }
        subtotalSet { shopMoney { amount } }
        totalTaxSet { shopMoney { amount } }
      }
    }
    refundShippingLines(first: 2) {
      nodes {
        subtotalAmountSet { shopMoney { amount } }
        taxAmountSet { shopMoney { amount } }
      }
    }
  }
  fragment FulfillmentFields on Fulfillment {
    id
    status
    createdAt
    updatedAt
    location { id }
    trackingInfo { company number url }
    fulfillmentLineItems(first: 10) {
      pageInfo { hasNextPage endCursor }
      nodes { lineItem { id } quantity }
    }
  }
`;

export const ORDERS_QUERY = /* GraphQL */ `
  query Orders($first: Int!, $after: String, $q: String) {
    orders(first: $first, after: $after, query: $q, sortKey: UPDATED_AT) {
      pageInfo { hasNextPage endCursor }
      nodes { ...OrderFields }
    }
  }
  ${ORDER_FIELDS}
`;

export const ORDER_BY_ID_QUERY = /* GraphQL */ `
  query OrderById($id: ID!) {
    order(id: $id) { ...OrderFields }
  }
  ${ORDER_FIELDS}
`;

export const ORDER_MORE_LINE_ITEMS_QUERY = /* GraphQL */ `
  query OrderMoreLineItems($id: ID!, $first: Int!, $after: String) {
    order(id: $id) {
      lineItems(first: $first, after: $after) {
        pageInfo { hasNextPage endCursor }
        nodes { ...LineItemFields }
      }
    }
  }
  fragment LineItemFields on LineItem {
    id
    sku
    name
    title
    variantTitle
    quantity
    currentQuantity
    variant { id }
    product { id }
    originalUnitPriceSet { shopMoney { amount } }
    discountedUnitPriceAfterAllDiscountsSet { shopMoney { amount } }
    taxLines { rate priceSet { shopMoney { amount } } }
  }
`;

/** Used when an order hit the inline limit of 3 refunds / 3 fulfillments / 10 transactions. */
export const ORDER_CHILD_IDS_QUERY = /* GraphQL */ `
  query OrderChildIds($id: ID!) {
    order(id: $id) {
      refunds(first: 50) { id }
      fulfillments(first: 50) { id }
      transactions(first: 100) {
        id
        kind
        status
        gateway
        processedAt
        amountSet { shopMoney { amount } }
        fees { amount { amount } }
      }
    }
  }
`;

export const REFUND_BY_ID_QUERY = /* GraphQL */ `
  query RefundById($id: ID!) {
    refund(id: $id) {
      id
      createdAt
      note
      totalRefundedSet { shopMoney { amount } }
      refundLineItems(first: 100) {
        pageInfo { hasNextPage endCursor }
        nodes {
          lineItem { id }
          quantity
          restockType
          location { id }
          subtotalSet { shopMoney { amount } }
          totalTaxSet { shopMoney { amount } }
        }
      }
      refundShippingLines(first: 5) {
        nodes {
          subtotalAmountSet { shopMoney { amount } }
          taxAmountSet { shopMoney { amount } }
        }
      }
    }
  }
`;

export const FULFILLMENT_BY_ID_QUERY = /* GraphQL */ `
  query FulfillmentById($id: ID!) {
    fulfillment(id: $id) {
      id
      status
      createdAt
      updatedAt
      location { id }
      trackingInfo { company number url }
      fulfillmentLineItems(first: 100) {
        pageInfo { hasNextPage endCursor }
        nodes { lineItem { id } quantity }
      }
    }
  }
`;

const CUSTOMER_FIELDS = /* GraphQL */ `
  fragment CustomerFields on Customer {
    id
    firstName
    lastName
    createdAt
    updatedAt
    state
    tags
    note
    defaultEmailAddress { emailAddress marketingState marketingUpdatedAt }
    defaultPhoneNumber { phoneNumber }
    defaultAddress { city province countryCodeV2 country zip }
  }
`;

export const CUSTOMERS_QUERY = /* GraphQL */ `
  query Customers($first: Int!, $after: String, $q: String) {
    customers(first: $first, after: $after, query: $q, sortKey: UPDATED_AT) {
      pageInfo { hasNextPage endCursor }
      nodes { ...CustomerFields }
    }
  }
  ${CUSTOMER_FIELDS}
`;

export const CUSTOMER_BY_ID_QUERY = /* GraphQL */ `
  query CustomerById($id: ID!) {
    customer(id: $id) { ...CustomerFields }
  }
  ${CUSTOMER_FIELDS}
`;

const LEVEL_FIELDS = /* GraphQL */ `
  fragment LevelFields on InventoryLevel {
    updatedAt
    location { id }
    item { id }
    quantities(names: ["available", "on_hand", "committed", "reserved", "damaged", "incoming"]) { name quantity }
  }
`;

export const LOCATION_LEVELS_QUERY = /* GraphQL */ `
  query LocationLevels($locationId: ID!, $first: Int!, $after: String, $q: String) {
    location(id: $locationId) {
      inventoryLevels(first: $first, after: $after, query: $q) {
        pageInfo { hasNextPage endCursor }
        nodes { ...LevelFields }
      }
    }
  }
  ${LEVEL_FIELDS}
`;

export const INVENTORY_ITEM_LEVELS_QUERY = /* GraphQL */ `
  query InventoryItemLevels($id: ID!) {
    inventoryItem(id: $id) {
      id
      tracked
      unitCost { amount }
      variants(first: 1) { nodes { id } }
      inventoryLevels(first: 50) { nodes { ...LevelFields } }
    }
  }
  ${LEVEL_FIELDS}
`;

export const WEBHOOKS_QUERY = /* GraphQL */ `
  query Webhooks($first: Int!, $after: String) {
    webhookSubscriptions(first: $first, after: $after) {
      pageInfo { hasNextPage endCursor }
      nodes {
        id
        topic
        uri
      }
    }
  }
`;

export const WEBHOOK_CREATE_MUTATION = /* GraphQL */ `
  mutation WebhookCreate($topic: WebhookSubscriptionTopic!, $sub: WebhookSubscriptionInput!) {
    webhookSubscriptionCreate(topic: $topic, webhookSubscription: $sub) {
      webhookSubscription { id topic uri }
      userErrors { field message }
    }
  }
`;

export const WEBHOOK_DELETE_MUTATION = /* GraphQL */ `
  mutation WebhookDelete($id: ID!) {
    webhookSubscriptionDelete(id: $id) {
      deletedWebhookSubscriptionId
      userErrors { field message }
    }
  }
`;

/**
 * Stock push (only in "push" mode, only for ERP-originated movements at Shopify locations).
 * `changeFromQuantity` makes it a compare-and-set, so a concurrent change in Shopify is never overwritten;
 * the idempotency key makes a retried request apply at most once.
 */
export const INVENTORY_ADJUST_MUTATION = /* GraphQL */ `
  mutation InventoryAdjust($input: InventoryAdjustQuantitiesInput!, $key: String!) {
    inventoryAdjustQuantities(input: $input) @idempotent(key: $key) {
      inventoryAdjustmentGroup { id createdAt reason }
      userErrors { field message code }
    }
  }
`;
