/**
 * JAN MAYEN ERP — database schema (PostgreSQL 16, Drizzle ORM).
 *
 * Conventions
 *  - Money is numeric(14,2) in MYR unless a column says otherwise; unit costs use scale 4.
 *  - `*_source` timestamps come from the external system (Shopify/Buffer); `synced_at` is when the ERP stored them.
 *  - External IDs (Shopify GIDs, Buffer IDs) are unique so re-imports update rows instead of duplicating them.
 *  - Every stock change is a row in stock_movements; every financial posting is a balanced journal entry.
 */
import { sql } from "drizzle-orm";
import {
  bigint,
  customType,
  bigserial,
  boolean,
  check,
  date,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

const money = (name: string) => numeric(name, { precision: 14, scale: 2 });
const unitCost = (name: string) => numeric(name, { precision: 14, scale: 4 });
const ts = (name: string) => timestamp(name, { withTimezone: true, mode: "date" });
const createdAt = () => ts("created_at").notNull().defaultNow();
const updatedAt = () => ts("updated_at").notNull().defaultNow();

export type Role =
  | "super_admin"
  | "director"
  | "finance_manager"
  | "accountant"
  | "auditor"
  | "inventory_manager"
  | "marketing_manager"
  | "operations";

/* ───────────────────────────── Identity, security & audit ───────────────────────────── */

export const users = pgTable(
  "users",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    email: text("email").notNull(),
    name: text("name").notNull(),
    passwordHash: text("password_hash").notNull(),
    role: text("role").$type<Role>().notNull(),
    isActive: boolean("is_active").notNull().default(true),
    mustChangePassword: boolean("must_change_password").notNull().default(false),
    failedLoginCount: integer("failed_login_count").notNull().default(0),
    lockedUntil: ts("locked_until"),
    lastLoginAt: ts("last_login_at"),
    passwordChangedAt: ts("password_changed_at"),
    /** Authenticator (TOTP) secret, encrypted with APP_ENCRYPTION_KEY. Set only once the user has confirmed a code. */
    totpSecret: text("totp_secret"),
    totpEnabledAt: ts("totp_enabled_at"),
    /** The last 30-second step a code was accepted for; a code is never accepted twice. */
    totpLastStep: bigint("totp_last_step", { mode: "number" }),
    /** A secret being set up but not yet confirmed with a code (encrypted). */
    totpPendingSecret: text("totp_pending_secret"),
    totpPendingAt: ts("totp_pending_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("users_email_uq").on(sql`lower(${t.email})`),
    check("users_totp_enabled_check", sql`(${t.totpEnabledAt} IS NULL) = (${t.totpSecret} IS NULL)`),
  ],
);

/** One-time recovery codes for two-factor sign-in. Only a SHA-256 hash is stored; the codes are shown once. */
export const userRecoveryCodes = pgTable(
  "user_recovery_codes",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    codeHash: text("code_hash").notNull(),
    usedAt: ts("used_at"),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("user_recovery_codes_uq").on(t.userId, t.codeHash)],
);

/**
 * The step between a correct password and the authenticator code. The browser holds the raw token in a short-lived
 * httpOnly cookie; only its SHA-256 is stored. A challenge allows a few codes and then must be started again.
 */
export const loginChallenges = pgTable(
  "login_challenges",
  {
    id: text("id").primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    attempts: integer("attempts").notNull().default(0),
    ip: text("ip"),
    createdAt: createdAt(),
    expiresAt: ts("expires_at").notNull(),
  },
  (t) => [index("login_challenges_user_idx").on(t.userId)],
);

export const sessions = pgTable(
  "sessions",
  {
    /** sha256 of the opaque session token; the raw token only ever lives in the httpOnly cookie. */
    id: text("id").primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    createdAt: createdAt(),
    expiresAt: ts("expires_at").notNull(),
    lastSeenAt: ts("last_seen_at").notNull().defaultNow(),
    ip: text("ip"),
    userAgent: text("user_agent"),
  },
  (t) => [index("sessions_user_idx").on(t.userId)],
);

export const loginAttempts = pgTable(
  "login_attempts",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    email: text("email").notNull(),
    ip: text("ip"),
    success: boolean("success").notNull(),
    createdAt: createdAt(),
  },
  (t) => [index("login_attempts_ip_idx").on(t.ip, t.createdAt), index("login_attempts_email_idx").on(t.email, t.createdAt)],
);

export const auditLogs = pgTable(
  "audit_logs",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    userId: uuid("user_id").references(() => users.id, { onDelete: "set null" }),
    action: text("action").notNull(),
    entityType: text("entity_type"),
    entityId: text("entity_id"),
    summary: text("summary"),
    before: jsonb("before"),
    after: jsonb("after"),
    ip: text("ip"),
    userAgent: text("user_agent"),
    createdAt: createdAt(),
  },
  (t) => [index("audit_logs_entity_idx").on(t.entityType, t.entityId), index("audit_logs_created_idx").on(t.createdAt)],
);

export const settings = pgTable("settings", {
  key: text("key").primaryKey(),
  value: jsonb("value").notNull(),
  updatedAt: updatedAt(),
  updatedBy: uuid("updated_by").references(() => users.id, { onDelete: "set null" }),
});

/** Secrets for third-party APIs, AES-256-GCM encrypted with APP_ENCRYPTION_KEY. Never returned to the browser. */
export const integrationCredentials = pgTable("integration_credentials", {
  provider: text("provider").primaryKey(), // shopify | buffer | anthropic | smtp
  encryptedPayload: text("encrypted_payload").notNull(),
  metadata: jsonb("metadata").notNull().default({}), // non-secret: shop domain, organization id, masked hints
  updatedAt: updatedAt(),
  updatedBy: uuid("updated_by").references(() => users.id, { onDelete: "set null" }),
});

export const documentSequences = pgTable("document_sequences", {
  prefix: text("prefix").primaryKey(),
  nextValue: integer("next_value").notNull().default(1),
});

export const notifications = pgTable(
  "notifications",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    type: text("type").notNull(), // new_order | low_stock | sync_failure | report_ready | ...
    severity: text("severity").$type<"info" | "warning" | "critical">().notNull().default("info"),
    title: text("title").notNull(),
    body: text("body"),
    entityType: text("entity_type"),
    entityId: text("entity_id"),
    /** Permission needed to see it, e.g. "orders.view". */
    permission: text("permission"),
    dedupeKey: text("dedupe_key"),
    createdAt: createdAt(),
  },
  (t) => [index("notifications_created_idx").on(t.createdAt), uniqueIndex("notifications_dedupe_uq").on(t.dedupeKey)],
);

export const notificationReads = pgTable(
  "notification_reads",
  {
    notificationId: integer("notification_id").notNull(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    readAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.notificationId, t.userId] })],
);

/* ───────────────────────────── Synchronisation ───────────────────────────── */

export const syncRuns = pgTable(
  "sync_runs",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    provider: text("provider").notNull(), // shopify | buffer
    resource: text("resource").notNull(), // products | orders | customers | inventory | channels | posts | metrics
    trigger: text("trigger").$type<"schedule" | "webhook" | "manual" | "initial">().notNull(),
    status: text("status").$type<"running" | "success" | "partial" | "failed">().notNull().default("running"),
    startedAt: ts("started_at").notNull().defaultNow(),
    finishedAt: ts("finished_at"),
    recordsProcessed: integer("records_processed").notNull().default(0),
    recordsCreated: integer("records_created").notNull().default(0),
    recordsUpdated: integer("records_updated").notNull().default(0),
    recordsFailed: integer("records_failed").notNull().default(0),
    error: text("error"),
    details: jsonb("details"),
    triggeredBy: uuid("triggered_by").references(() => users.id, { onDelete: "set null" }),
  },
  (t) => [index("sync_runs_provider_idx").on(t.provider, t.resource, t.startedAt)],
);

export const syncErrors = pgTable(
  "sync_errors",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    syncRunId: integer("sync_run_id"),
    provider: text("provider").notNull(),
    resource: text("resource").notNull(),
    externalId: text("external_id"),
    error: text("error").notNull(),
    payload: jsonb("payload"),
    retryCount: integer("retry_count").notNull().default(0),
    resolvedAt: ts("resolved_at"),
    createdAt: createdAt(),
  },
  (t) => [index("sync_errors_open_idx").on(t.provider, t.resolvedAt)],
);

export const syncState = pgTable(
  "sync_state",
  {
    provider: text("provider").notNull(),
    resource: text("resource").notNull(),
    /** High-water mark of the external updated_at we have fully imported. */
    watermark: ts("watermark"),
    lastSuccessAt: ts("last_success_at"),
    lastAttemptAt: ts("last_attempt_at"),
    lastError: text("last_error"),
    updatedAt: updatedAt(),
  },
  (t) => [primaryKey({ columns: [t.provider, t.resource] })],
);

export const webhookEvents = pgTable(
  "webhook_events",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    provider: text("provider").notNull(),
    /** Shopify X-Shopify-Webhook-Id / event id — unique, so a redelivered webhook is ignored. */
    deliveryId: text("delivery_id").notNull(),
    topic: text("topic").notNull(),
    shopDomain: text("shop_domain"),
    resourceId: text("resource_id"),
    payload: jsonb("payload").notNull(),
    status: text("status").$type<"pending" | "processed" | "failed" | "ignored">().notNull().default("pending"),
    attempts: integer("attempts").notNull().default(0),
    error: text("error"),
    receivedAt: ts("received_at").notNull().defaultNow(),
    processedAt: ts("processed_at"),
  },
  (t) => [uniqueIndex("webhook_events_delivery_uq").on(t.provider, t.deliveryId), index("webhook_events_status_idx").on(t.status)],
);

/* ───────────────────────────── Catalogue ───────────────────────────── */

export const suppliers = pgTable(
  "suppliers",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    code: text("code").notNull(),
    name: text("name").notNull(),
    contactName: text("contact_name"),
    email: text("email"),
    phone: text("phone"),
    address: text("address"),
    country: text("country").default("MY"),
    currency: text("currency").notNull().default("MYR"),
    paymentTermsDays: integer("payment_terms_days").notNull().default(30),
    defaultLeadTimeDays: integer("default_lead_time_days").notNull().default(21),
    taxId: text("tax_id"), // LHDN TIN
    businessRegNo: text("business_reg_no"), // SSM BRN
    sstNo: text("sst_no"),
    /** e-Invoice party details beyond the fields above (ID type, structured address, MSIC): src/lib/einvoice/parties.ts. */
    einvoiceProfile: jsonb("einvoice_profile"),
    /**
     * Set when JAN MAYEN must issue a self-billed e-Invoice for this supplier's invoices, e.g. a foreign
     * service provider (classification 035). Null: the supplier issues its own e-Invoice.
     */
    selfBilledClassification: text("self_billed_classification"),
    /** Withholding tax code usually due on this supplier's invoices (suggested on each new invoice). */
    withholdingCodeId: uuid("withholding_code_id"),
    bankName: text("bank_name"),
    bankAccountName: text("bank_account_name"),
    bankAccountNo: text("bank_account_no"),
    notes: text("notes"),
    isActive: boolean("is_active").notNull().default(true),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("suppliers_code_uq").on(t.code)],
);

export const products = pgTable(
  "products",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopifyId: text("shopify_id"),
    title: text("title").notNull(),
    handle: text("handle"),
    descriptionHtml: text("description_html"),
    productType: text("product_type"),
    category: text("category"), // Shopify taxonomy full name, or ERP category
    collectionName: text("collection_name"), // primary collection used for reporting (editable)
    season: text("season"),
    vendor: text("vendor"),
    status: text("status").notNull().default("ACTIVE"), // ACTIVE | DRAFT | ARCHIVED
    tags: text("tags").array().notNull().default(sql`'{}'::text[]`),
    imageUrl: text("image_url"),
    images: jsonb("images").$type<{ url: string; altText?: string | null }[]>().notNull().default([]),
    defaultSupplierId: uuid("default_supplier_id").references(() => suppliers.id, { onDelete: "set null" }),
    source: text("source").$type<"shopify" | "erp">().notNull().default("shopify"),
    createdAtSource: ts("created_at_source"),
    updatedAtSource: ts("updated_at_source"),
    syncedAt: ts("synced_at"),
    deletedAt: ts("deleted_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("products_shopify_uq").on(t.shopifyId), index("products_title_idx").on(t.title)],
);

export const collections = pgTable(
  "collections",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopifyId: text("shopify_id"),
    title: text("title").notNull(),
    handle: text("handle"),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("collections_shopify_uq").on(t.shopifyId)],
);

export const productCollections = pgTable(
  "product_collections",
  {
    productId: uuid("product_id")
      .notNull()
      .references(() => products.id, { onDelete: "cascade" }),
    collectionId: uuid("collection_id")
      .notNull()
      .references(() => collections.id, { onDelete: "cascade" }),
  },
  (t) => [primaryKey({ columns: [t.productId, t.collectionId] })],
);

export const variants = pgTable(
  "variants",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    productId: uuid("product_id")
      .notNull()
      .references(() => products.id, { onDelete: "cascade" }),
    shopifyId: text("shopify_id"),
    shopifyInventoryItemId: text("shopify_inventory_item_id"),
    sku: text("sku"),
    barcode: text("barcode"),
    title: text("title").notNull(),
    color: text("color"),
    size: text("size"),
    design: text("design"),
    options: jsonb("options").$type<{ name: string; value: string }[]>().notNull().default([]),
    position: integer("position").notNull().default(1),
    price: money("price").notNull().default("0"),
    compareAtPrice: money("compare_at_price"),
    /** Cost recorded in Shopify (InventoryItem.unitCost). Used until the ERP has its own receipt history. */
    shopifyUnitCost: unitCost("shopify_unit_cost"),
    /** ERP weighted-average landed cost, updated by goods receipts. */
    avgCost: unitCost("avg_cost"),
    tracked: boolean("tracked").notNull().default(true),
    taxable: boolean("taxable").notNull().default(true),
    imageUrl: text("image_url"),
    status: text("status").notNull().default("active"), // active | discontinued
    reorderPoint: integer("reorder_point"),
    reorderQty: integer("reorder_qty"),
    leadTimeDays: integer("lead_time_days"),
    weightGrams: integer("weight_grams"),
    preferredSupplierId: uuid("preferred_supplier_id").references(() => suppliers.id, { onDelete: "set null" }),
    createdAtSource: ts("created_at_source"),
    deletedAt: ts("deleted_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("variants_shopify_uq").on(t.shopifyId),
    uniqueIndex("variants_inventory_item_uq").on(t.shopifyInventoryItemId),
    index("variants_product_idx").on(t.productId),
    index("variants_sku_idx").on(t.sku),
  ],
);

/* ───────────────────────────── Warehouses & stock ───────────────────────────── */

export const warehouses = pgTable(
  "warehouses",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    code: text("code").notNull(),
    name: text("name").notNull(),
    /** shopify_location: quantities mirror Shopify. erp: stock is fully managed in the ERP. */
    type: text("type").$type<"shopify_location" | "erp">().notNull().default("erp"),
    shopifyLocationId: text("shopify_location_id"),
    address: text("address"),
    isActive: boolean("is_active").notNull().default(true),
    isDefault: boolean("is_default").notNull().default(false),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("warehouses_code_uq").on(t.code), uniqueIndex("warehouses_shopify_uq").on(t.shopifyLocationId)],
);

export const stockLevels = pgTable(
  "stock_levels",
  {
    variantId: uuid("variant_id")
      .notNull()
      .references(() => variants.id, { onDelete: "cascade" }),
    warehouseId: uuid("warehouse_id")
      .notNull()
      .references(() => warehouses.id, { onDelete: "cascade" }),
    onHand: integer("on_hand").notNull().default(0),
    available: integer("available").notNull().default(0),
    committed: integer("committed").notNull().default(0),
    reserved: integer("reserved").notNull().default(0),
    damaged: integer("damaged").notNull().default(0),
    incoming: integer("incoming").notNull().default(0),
    shopifySyncedAt: ts("shopify_synced_at"),
    updatedAt: updatedAt(),
  },
  (t) => [primaryKey({ columns: [t.variantId, t.warehouseId] }), index("stock_levels_wh_idx").on(t.warehouseId)],
);

export type MovementType =
  | "opening"
  | "sale"
  | "return"
  | "purchase_receipt"
  | "adjustment"
  | "transfer_out"
  | "transfer_in"
  | "stocktake"
  | "damage"
  | "write_off"
  | "shopify_sync"
  | "purchase_return";

export const stockMovements = pgTable(
  "stock_movements",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    movementNo: text("movement_no").notNull(),
    movementDate: ts("movement_date").notNull().defaultNow(),
    variantId: uuid("variant_id")
      .notNull()
      .references(() => variants.id, { onDelete: "restrict" }),
    warehouseId: uuid("warehouse_id")
      .notNull()
      .references(() => warehouses.id, { onDelete: "restrict" }),
    movementType: text("movement_type").$type<MovementType>().notNull(),
    /** Change in on-hand units (positive in, negative out). */
    quantity: integer("quantity").notNull(),
    /** Change in the damaged bucket (subset of on-hand). */
    damagedDelta: integer("damaged_delta").notNull().default(0),
    unitCost: unitCost("unit_cost"),
    onHandAfter: integer("on_hand_after"),
    referenceType: text("reference_type"), // order | refund | grn | adjustment | transfer | stocktake | shopify
    referenceId: text("reference_id"),
    referenceNo: text("reference_no"),
    note: text("note"),
    source: text("source").$type<"erp" | "shopify" | "system">().notNull().default("erp"),
    shopifyPushStatus: text("shopify_push_status").$type<"not_applicable" | "pending" | "pushed" | "failed">().notNull().default("not_applicable"),
    idempotencyKey: text("idempotency_key"),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [
    index("stock_movements_variant_idx").on(t.variantId, t.movementDate),
    index("stock_movements_ref_idx").on(t.referenceType, t.referenceId),
    uniqueIndex("stock_movements_idem_uq").on(t.idempotencyKey),
  ],
);

/** FIFO receipt layers, used for stock ageing (valuation uses weighted-average cost). */
export const costLayers = pgTable(
  "cost_layers",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    variantId: uuid("variant_id")
      .notNull()
      .references(() => variants.id, { onDelete: "cascade" }),
    receivedAt: ts("received_at").notNull(),
    quantityReceived: integer("quantity_received").notNull(),
    quantityRemaining: integer("quantity_remaining").notNull(),
    unitCost: unitCost("unit_cost").notNull(),
    sourceType: text("source_type").notNull(), // opening | grn | return | adjustment
    sourceId: text("source_id"),
    createdAt: createdAt(),
  },
  (t) => [index("cost_layers_variant_idx").on(t.variantId, t.receivedAt), check("cost_layers_remaining_ck", sql`${t.quantityRemaining} >= 0`)],
);

export const stockAdjustments = pgTable("stock_adjustments", {
  id: uuid("id").primaryKey().defaultRandom(),
  adjustmentNo: text("adjustment_no").notNull().unique(),
  warehouseId: uuid("warehouse_id")
    .notNull()
    .references(() => warehouses.id),
  reason: text("reason").notNull(), // correction | damage | write_off | found | sample | gift | other
  status: text("status").$type<"draft" | "posted">().notNull().default("draft"),
  note: text("note"),
  createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
  postedBy: uuid("posted_by").references(() => users.id, { onDelete: "set null" }),
  postedAt: ts("posted_at"),
  createdAt: createdAt(),
});

export const stockAdjustmentLines = pgTable("stock_adjustment_lines", {
  id: uuid("id").primaryKey().defaultRandom(),
  adjustmentId: uuid("adjustment_id")
    .notNull()
    .references(() => stockAdjustments.id, { onDelete: "cascade" }),
  variantId: uuid("variant_id")
    .notNull()
    .references(() => variants.id),
  quantity: integer("quantity").notNull(), // signed delta
  note: text("note"),
});

export const stockTransfers = pgTable("stock_transfers", {
  id: uuid("id").primaryKey().defaultRandom(),
  transferNo: text("transfer_no").notNull().unique(),
  fromWarehouseId: uuid("from_warehouse_id")
    .notNull()
    .references(() => warehouses.id),
  toWarehouseId: uuid("to_warehouse_id")
    .notNull()
    .references(() => warehouses.id),
  status: text("status").$type<"draft" | "in_transit" | "received" | "cancelled">().notNull().default("draft"),
  note: text("note"),
  shippedAt: ts("shipped_at"),
  receivedAt: ts("received_at"),
  createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
  createdAt: createdAt(),
});

export const stockTransferLines = pgTable("stock_transfer_lines", {
  id: uuid("id").primaryKey().defaultRandom(),
  transferId: uuid("transfer_id")
    .notNull()
    .references(() => stockTransfers.id, { onDelete: "cascade" }),
  variantId: uuid("variant_id")
    .notNull()
    .references(() => variants.id),
  quantity: integer("quantity").notNull(),
  receivedQuantity: integer("received_quantity"),
});

export const stocktakes = pgTable("stocktakes", {
  id: uuid("id").primaryKey().defaultRandom(),
  stocktakeNo: text("stocktake_no").notNull().unique(),
  warehouseId: uuid("warehouse_id")
    .notNull()
    .references(() => warehouses.id),
  status: text("status").$type<"counting" | "posted" | "cancelled">().notNull().default("counting"),
  note: text("note"),
  createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
  postedBy: uuid("posted_by").references(() => users.id, { onDelete: "set null" }),
  postedAt: ts("posted_at"),
  createdAt: createdAt(),
});

export const stocktakeLines = pgTable(
  "stocktake_lines",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    stocktakeId: uuid("stocktake_id")
      .notNull()
      .references(() => stocktakes.id, { onDelete: "cascade" }),
    variantId: uuid("variant_id")
      .notNull()
      .references(() => variants.id),
    systemQty: integer("system_qty").notNull(),
    countedQty: integer("counted_qty"),
  },
  (t) => [uniqueIndex("stocktake_lines_uq").on(t.stocktakeId, t.variantId)],
);

/* ───────────────────────────── Purchasing ───────────────────────────── */

export const purchaseRequisitions = pgTable("purchase_requisitions", {
  id: uuid("id").primaryKey().defaultRandom(),
  requisitionNo: text("requisition_no").notNull().unique(),
  status: text("status").$type<"draft" | "submitted" | "approved" | "rejected" | "converted">().notNull().default("draft"),
  neededBy: date("needed_by"),
  note: text("note"),
  requestedBy: uuid("requested_by").references(() => users.id, { onDelete: "set null" }),
  approvedBy: uuid("approved_by").references(() => users.id, { onDelete: "set null" }),
  approvedAt: ts("approved_at"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const purchaseRequisitionLines = pgTable("purchase_requisition_lines", {
  id: uuid("id").primaryKey().defaultRandom(),
  requisitionId: uuid("requisition_id")
    .notNull()
    .references(() => purchaseRequisitions.id, { onDelete: "cascade" }),
  variantId: uuid("variant_id")
    .notNull()
    .references(() => variants.id),
  quantity: integer("quantity").notNull(),
  supplierId: uuid("supplier_id").references(() => suppliers.id, { onDelete: "set null" }),
  estimatedUnitCost: unitCost("estimated_unit_cost"),
  note: text("note"),
});

export const purchaseOrders = pgTable(
  "purchase_orders",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    poNo: text("po_no").notNull().unique(),
    supplierId: uuid("supplier_id")
      .notNull()
      .references(() => suppliers.id),
    requisitionId: uuid("requisition_id").references(() => purchaseRequisitions.id, { onDelete: "set null" }),
    status: text("status")
      .$type<"draft" | "approved" | "sent" | "partially_received" | "received" | "closed" | "cancelled">()
      .notNull()
      .default("draft"),
    orderDate: date("order_date").notNull(),
    expectedDate: date("expected_date"),
    currency: text("currency").notNull().default("MYR"),
    exchangeRate: numeric("exchange_rate", { precision: 14, scale: 6 }).notNull().default("1"),
    note: text("note"),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    approvedBy: uuid("approved_by").references(() => users.id, { onDelete: "set null" }),
    approvedAt: ts("approved_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("purchase_orders_supplier_idx").on(t.supplierId)],
);

export const purchaseOrderLines = pgTable("purchase_order_lines", {
  id: uuid("id").primaryKey().defaultRandom(),
  purchaseOrderId: uuid("purchase_order_id")
    .notNull()
    .references(() => purchaseOrders.id, { onDelete: "cascade" }),
  variantId: uuid("variant_id")
    .notNull()
    .references(() => variants.id),
  description: text("description"),
  quantity: integer("quantity").notNull(),
  /** Price in the PO currency. */
  unitCost: unitCost("unit_cost").notNull(),
  quantityReceived: integer("quantity_received").notNull().default(0),
});

export const goodsReceipts = pgTable("goods_receipts", {
  id: uuid("id").primaryKey().defaultRandom(),
  grnNo: text("grn_no").notNull().unique(),
  purchaseOrderId: uuid("purchase_order_id")
    .notNull()
    .references(() => purchaseOrders.id),
  warehouseId: uuid("warehouse_id")
    .notNull()
    .references(() => warehouses.id),
  receivedDate: date("received_date").notNull(),
  status: text("status").$type<"draft" | "posted" | "cancelled">().notNull().default("draft"),
  note: text("note"),
  receivedBy: uuid("received_by").references(() => users.id, { onDelete: "set null" }),
  postedAt: ts("posted_at"),
  createdAt: createdAt(),
});

export const goodsReceiptLines = pgTable("goods_receipt_lines", {
  id: uuid("id").primaryKey().defaultRandom(),
  goodsReceiptId: uuid("goods_receipt_id")
    .notNull()
    .references(() => goodsReceipts.id, { onDelete: "cascade" }),
  purchaseOrderLineId: uuid("purchase_order_line_id")
    .notNull()
    .references(() => purchaseOrderLines.id),
  variantId: uuid("variant_id")
    .notNull()
    .references(() => variants.id),
  quantity: integer("quantity").notNull(),
  /** Supplier price converted to MYR. */
  unitCostMyr: unitCost("unit_cost_myr").notNull(),
  /** Allocated landed charges per unit (MYR), set when the GRN is posted. */
  landedCostPerUnit: unitCost("landed_cost_per_unit").notNull().default("0"),
});

/** Freight, duties, packaging etc. allocated across a GRN's lines. */
export const landedCostCharges = pgTable("landed_cost_charges", {
  id: uuid("id").primaryKey().defaultRandom(),
  goodsReceiptId: uuid("goods_receipt_id")
    .notNull()
    .references(() => goodsReceipts.id, { onDelete: "cascade" }),
  chargeType: text("charge_type").$type<"shipping" | "import_duty" | "packaging" | "insurance" | "customs_clearance" | "other">().notNull(),
  description: text("description"),
  amount: money("amount").notNull(),
  allocationMethod: text("allocation_method").$type<"value" | "quantity" | "weight">().notNull().default("value"),
  supplierId: uuid("supplier_id").references(() => suppliers.id, { onDelete: "set null" }),
  createdAt: createdAt(),
});

export const supplierInvoices = pgTable(
  "supplier_invoices",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    internalNo: text("internal_no").notNull().unique(),
    supplierInvoiceNo: text("supplier_invoice_no").notNull(),
    supplierId: uuid("supplier_id")
      .notNull()
      .references(() => suppliers.id),
    purchaseOrderId: uuid("purchase_order_id").references(() => purchaseOrders.id, { onDelete: "set null" }),
    goodsReceiptId: uuid("goods_receipt_id").references(() => goodsReceipts.id, { onDelete: "set null" }),
    invoiceDate: date("invoice_date").notNull(),
    dueDate: date("due_date").notNull(),
    currency: text("currency").notNull().default("MYR"),
    exchangeRate: numeric("exchange_rate", { precision: 14, scale: 6 }).notNull().default("1"),
    subtotal: money("subtotal").notNull(),
    taxAmount: money("tax_amount").notNull().default("0"),
    total: money("total").notNull(),
    totalMyr: money("total_myr").notNull(),
    /**
     * Ringgit settled: payments, credit notes and withholding tax. Withholding tax is settled when the invoice is
     * posted (the amount is credited to the supplier), so amountPaidMyr includes withheldMyr.
     */
    amountPaidMyr: money("amount_paid_myr").notNull().default("0"),
    /** Withholding tax deducted from what the supplier is paid, owed to LHDN instead (account 2390). */
    withheldMyr: money("withheld_myr").notNull().default("0"),
    status: text("status").$type<"draft" | "posted" | "partially_paid" | "paid" | "void">().notNull().default("draft"),
    /** LHDN UUID of the e-Invoice the supplier issued for this invoice, when there is one. */
    supplierEinvoiceUuid: text("supplier_einvoice_uuid"),
    /** Customs Form No. 1 / 9 reference for imported goods, carried onto a self-billed e-Invoice. */
    customsFormRef: text("customs_form_ref"),
    note: text("note"),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("supplier_invoices_uq").on(t.supplierId, t.supplierInvoiceNo)],
);

export const supplierInvoiceLines = pgTable("supplier_invoice_lines", {
  id: uuid("id").primaryKey().defaultRandom(),
  supplierInvoiceId: uuid("supplier_invoice_id")
    .notNull()
    .references(() => supplierInvoices.id, { onDelete: "cascade" }),
  description: text("description").notNull(),
  accountId: uuid("account_id").notNull(),
  quantity: numeric("quantity", { precision: 14, scale: 3 }).notNull().default("1"),
  unitPrice: unitCost("unit_price").notNull(),
  amount: money("amount").notNull(),
  taxCode: text("tax_code"),
});

export const supplierPayments = pgTable("supplier_payments", {
  id: uuid("id").primaryKey().defaultRandom(),
  paymentNo: text("payment_no").notNull().unique(),
  supplierId: uuid("supplier_id")
    .notNull()
    .references(() => suppliers.id),
  paymentDate: date("payment_date").notNull(),
  bankAccountId: uuid("bank_account_id").notNull(),
  amountMyr: money("amount_myr").notNull(),
  reference: text("reference"),
  note: text("note"),
  /** A void payment's entry is reversed and its allocations no longer count against the invoices. */
  status: text("status").$type<"posted" | "void">().notNull().default("posted"),
  voidedAt: ts("voided_at"),
  voidedBy: uuid("voided_by").references(() => users.id, { onDelete: "set null" }),
  voidReason: text("void_reason"),
  createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
  createdAt: createdAt(),
});

export const supplierPaymentAllocations = pgTable("supplier_payment_allocations", {
  id: uuid("id").primaryKey().defaultRandom(),
  paymentId: uuid("payment_id")
    .notNull()
    .references(() => supplierPayments.id, { onDelete: "cascade" }),
  supplierInvoiceId: uuid("supplier_invoice_id")
    .notNull()
    .references(() => supplierInvoices.id),
  /** Cash applied to the invoice, in ringgit. */
  amountMyr: money("amount_myr").notNull(),
  /**
   * When a foreign-currency invoice is settled in full, the ringgit booked on it less the ringgit paid:
   * positive is a realised exchange gain, negative a loss (posted to 4910). The invoice is credited with
   * amount + difference.
   */
  fxDifferenceMyr: money("fx_difference_myr").notNull().default("0"),
});

/* Supplier credit notes and purchase returns */

/** Goods sent back to a supplier from a posted goods receipt. */
export const purchaseReturns = pgTable("purchase_returns", {
  id: uuid("id").primaryKey().defaultRandom(),
  returnNo: text("return_no").notNull().unique(),
  supplierId: uuid("supplier_id")
    .notNull()
    .references(() => suppliers.id),
  goodsReceiptId: uuid("goods_receipt_id")
    .notNull()
    .references(() => goodsReceipts.id),
  warehouseId: uuid("warehouse_id")
    .notNull()
    .references(() => warehouses.id),
  returnDate: date("return_date").notNull(),
  status: text("status").$type<"draft" | "posted" | "cancelled">().notNull().default("draft"),
  reason: text("reason").notNull(),
  note: text("note"),
  /** Posted from a Shopify location in mirror mode: cost and ledger only; the units leave when Shopify is updated. */
  costOnly: boolean("cost_only").notNull().default(false),
  createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
  postedBy: uuid("posted_by").references(() => users.id, { onDelete: "set null" }),
  postedAt: ts("posted_at"),
  createdAt: createdAt(),
});

export const purchaseReturnLines = pgTable("purchase_return_lines", {
  id: uuid("id").primaryKey().defaultRandom(),
  purchaseReturnId: uuid("purchase_return_id")
    .notNull()
    .references(() => purchaseReturns.id, { onDelete: "cascade" }),
  goodsReceiptLineId: uuid("goods_receipt_line_id")
    .notNull()
    .references(() => goodsReceiptLines.id),
  variantId: uuid("variant_id")
    .notNull()
    .references(() => variants.id),
  quantity: integer("quantity").notNull(),
  /** The supplier's price in MYR from the goods receipt: what the supplier is expected to credit. */
  unitCostMyr: unitCost("unit_cost_myr").notNull(),
  /** Average cost the units left inventory at, set when the return is posted. */
  unitAvgCost: unitCost("unit_avg_cost"),
});

export const supplierCreditNotes = pgTable(
  "supplier_credit_notes",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    creditNo: text("credit_no").notNull().unique(),
    supplierCreditNoteNo: text("supplier_credit_note_no").notNull(),
    supplierId: uuid("supplier_id")
      .notNull()
      .references(() => suppliers.id),
    supplierInvoiceId: uuid("supplier_invoice_id").references(() => supplierInvoices.id, { onDelete: "set null" }),
    purchaseReturnId: uuid("purchase_return_id").references(() => purchaseReturns.id, { onDelete: "set null" }),
    creditDate: date("credit_date").notNull(),
    currency: text("currency").notNull().default("MYR"),
    exchangeRate: numeric("exchange_rate", { precision: 14, scale: 6 }).notNull().default("1"),
    subtotal: money("subtotal").notNull(),
    taxAmount: money("tax_amount").notNull().default("0"),
    total: money("total").notNull(),
    totalMyr: money("total_myr").notNull(),
    /** Ringgit applied to invoices or refunded by the supplier. */
    amountAppliedMyr: money("amount_applied_myr").notNull().default("0"),
    status: text("status").$type<"draft" | "posted" | "partially_applied" | "applied" | "void">().notNull().default("draft"),
    note: text("note"),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("supplier_credit_notes_uq").on(t.supplierId, t.supplierCreditNoteNo)],
);

export const supplierCreditNoteLines = pgTable("supplier_credit_note_lines", {
  id: uuid("id").primaryKey().defaultRandom(),
  creditNoteId: uuid("credit_note_id")
    .notNull()
    .references(() => supplierCreditNotes.id, { onDelete: "cascade" }),
  description: text("description").notNull(),
  accountId: uuid("account_id")
    .notNull()
    .references(() => accounts.id),
  quantity: numeric("quantity", { precision: 14, scale: 3 }).notNull().default("1"),
  unitPrice: unitCost("unit_price").notNull(),
  amount: money("amount").notNull(),
  taxCode: text("tax_code"),
});

/** A credit note used against an invoice (no ledger entry) or refunded in cash (Dr bank, Cr 2000). */
export const supplierCreditApplications = pgTable("supplier_credit_applications", {
  id: uuid("id").primaryKey().defaultRandom(),
  creditNoteId: uuid("credit_note_id")
    .notNull()
    .references(() => supplierCreditNotes.id),
  kind: text("kind").$type<"invoice" | "refund">().notNull(),
  supplierInvoiceId: uuid("supplier_invoice_id").references(() => supplierInvoices.id),
  bankAccountId: uuid("bank_account_id").references(() => bankAccounts.id),
  appliedDate: date("applied_date").notNull(),
  amountMyr: money("amount_myr").notNull(),
  reference: text("reference"),
  createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
  createdAt: createdAt(),
});

/**
 * Quantity changes the ERP has already costed and posted but Shopify has not made yet: cost-only goods receipts
 * and purchase returns at Shopify locations in mirror mode. When the sync sees Shopify's on-hand move the same
 * way, the matching units are recorded against the document instead of being valued a second time.
 */
export const shopifyExpectedChanges = pgTable(
  "shopify_expected_changes",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    variantId: uuid("variant_id")
      .notNull()
      .references(() => variants.id),
    warehouseId: uuid("warehouse_id")
      .notNull()
      .references(() => warehouses.id),
    /** Signed units still expected: positive for a receipt, negative for a return. */
    quantity: integer("quantity").notNull(),
    originalQuantity: integer("original_quantity").notNull(),
    unitCost: unitCost("unit_cost"),
    sourceType: text("source_type").$type<"grn" | "purchase_return">().notNull(),
    sourceId: uuid("source_id").notNull(),
    referenceNo: text("reference_no").notNull(),
    createdAt: createdAt(),
    settledAt: ts("settled_at"),
  },
  (t) => [index("shopify_expected_open_idx").on(t.variantId, t.warehouseId).where(sql`quantity <> 0`)],
);

/* ───────────────────────────── Customers & sales ───────────────────────────── */

export const customers = pgTable(
  "customers",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopifyId: text("shopify_id"),
    firstName: text("first_name"),
    lastName: text("last_name"),
    email: text("email"),
    phone: text("phone"),
    city: text("city"),
    state: text("state"),
    country: text("country"),
    countryCode: text("country_code"),
    postcode: text("postcode"),
    emailMarketingState: text("email_marketing_state"), // SUBSCRIBED | NOT_SUBSCRIBED | UNSUBSCRIBED | PENDING ...
    emailMarketingConsentAt: ts("email_marketing_consent_at"),
    tags: text("tags").array().notNull().default(sql`'{}'::text[]`),
    accountState: text("account_state"),
    taxId: text("tax_id"), // buyer TIN for LHDN e-Invoice where provided
    /** Details the buyer gave for an individual e-Invoice (ID number, address, phone): src/lib/einvoice/parties.ts. */
    einvoiceProfile: jsonb("einvoice_profile"),
    note: text("note"),
    createdAtSource: ts("created_at_source"),
    updatedAtSource: ts("updated_at_source"),
    syncedAt: ts("synced_at"),
    // Derived metrics (refreshed by the CRM job from order data)
    firstOrderAt: ts("first_order_at"),
    lastOrderAt: ts("last_order_at"),
    ordersCount: integer("orders_count").notNull().default(0),
    totalSpent: money("total_spent").notNull().default("0"),
    averageOrderValue: money("average_order_value").notNull().default("0"),
    clvEstimate: money("clv_estimate"),
    preferredCategory: text("preferred_category"),
    rfmScore: text("rfm_score"),
    segment: text("segment"),
    metricsUpdatedAt: ts("metrics_updated_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("customers_shopify_uq").on(t.shopifyId), index("customers_email_idx").on(sql`lower(${t.email})`), index("customers_segment_idx").on(t.segment)],
);

export const orders = pgTable(
  "orders",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopifyId: text("shopify_id"),
    orderNumber: text("order_number").notNull(),
    channel: text("channel").notNull().default("online_store"),
    sourceName: text("source_name"),
    customerId: uuid("customer_id").references(() => customers.id, { onDelete: "set null" }),
    email: text("email"),
    processedAt: ts("processed_at").notNull(),
    createdAtSource: ts("created_at_source"),
    updatedAtSource: ts("updated_at_source"),
    cancelledAt: ts("cancelled_at"),
    cancelReason: text("cancel_reason"),
    closedAt: ts("closed_at"),
    test: boolean("test").notNull().default(false),
    /** Excluded from sales/profit reporting (test order or cancelled without payment). */
    isExcluded: boolean("is_excluded").notNull().default(false),
    excludedReason: text("excluded_reason"),
    financialStatus: text("financial_status"),
    fulfillmentStatus: text("fulfillment_status"),
    returnStatus: text("return_status"),
    currency: text("currency").notNull().default("MYR"),
    taxesIncluded: boolean("taxes_included").notNull().default(false),
    subtotal: money("subtotal").notNull().default("0"),
    totalDiscounts: money("total_discounts").notNull().default("0"),
    totalShipping: money("total_shipping").notNull().default("0"),
    totalTax: money("total_tax").notNull().default("0"),
    totalPrice: money("total_price").notNull().default("0"),
    totalRefunded: money("total_refunded").notNull().default("0"),
    currentTotal: money("current_total").notNull().default("0"),
    /** Product sales before discounts, excluding tax. */
    grossSales: money("gross_sales").notNull().default("0"),
    /** Line-level discounts excluding tax. */
    discountAmount: money("discount_amount").notNull().default("0"),
    /** Product sales after discounts, excluding tax and shipping. */
    netSales: money("net_sales").notNull().default("0"),
    /** Shipping charged to the customer after shipping discounts, excluding tax. */
    shippingIncome: money("shipping_income").notNull().default("0"),
    /** Gift cards sold on the order: owed to the holder until spent (2400), not sales. */
    giftCardSales: money("gift_card_sales").notNull().default("0"),
    cogs: money("cogs").notNull().default("0"),
    /** Gateway fees reported by Shopify transactions (Shopify Payments only). */
    gatewayFeesActual: money("gateway_fees_actual").notNull().default("0"),
    /** Management estimate from Settings → gateway fee rules when no actual fee is available. */
    gatewayFeesEstimated: money("gateway_fees_estimated").notNull().default("0"),
    /** Actual courier cost paid by JAN MAYEN (entered or imported). */
    shippingCost: money("shipping_cost"),
    amountReceived: money("amount_received").notNull().default("0"),
    paymentGateways: text("payment_gateways").array().notNull().default(sql`'{}'::text[]`),
    discountCodes: text("discount_codes").array().notNull().default(sql`'{}'::text[]`),
    tags: text("tags").array().notNull().default(sql`'{}'::text[]`),
    note: text("note"),
    shipCity: text("ship_city"),
    shipState: text("ship_state"),
    shipCountry: text("ship_country"),
    shipCountryCode: text("ship_country_code"),
    shipPostcode: text("ship_postcode"),
    utmSource: text("utm_source"),
    utmMedium: text("utm_medium"),
    utmCampaign: text("utm_campaign"),
    utmContent: text("utm_content"),
    utmTerm: text("utm_term"),
    firstUtmSource: text("first_utm_source"),
    firstUtmCampaign: text("first_utm_campaign"),
    referrerSource: text("referrer_source"),
    landingPage: text("landing_page"),
    raw: jsonb("raw"),
    syncedAt: ts("synced_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("orders_shopify_uq").on(t.shopifyId),
    index("orders_processed_idx").on(t.processedAt),
    index("orders_customer_idx").on(t.customerId),
    index("orders_utm_campaign_idx").on(t.utmCampaign),
  ],
);

export const orderLines = pgTable(
  "order_lines",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orderId: uuid("order_id")
      .notNull()
      .references(() => orders.id, { onDelete: "cascade" }),
    shopifyId: text("shopify_id"),
    variantId: uuid("variant_id").references(() => variants.id, { onDelete: "set null" }),
    productId: uuid("product_id").references(() => products.id, { onDelete: "set null" }),
    sku: text("sku"),
    title: text("title").notNull(),
    variantTitle: text("variant_title"),
    quantity: integer("quantity").notNull(),
    currentQuantity: integer("current_quantity").notNull(),
    unitPrice: money("unit_price").notNull(),
    grossAmount: money("gross_amount").notNull(),
    discountAmount: money("discount_amount").notNull().default("0"),
    netAmount: money("net_amount").notNull(),
    taxAmount: money("tax_amount").notNull().default("0"),
    unitCost: unitCost("unit_cost"),
    costSource: text("cost_source").$type<"erp_avg_cost" | "shopify_unit_cost" | "missing">().notNull().default("missing"),
    cogsAmount: money("cogs_amount").notNull().default("0"),
  },
  (t) => [uniqueIndex("order_lines_shopify_uq").on(t.shopifyId), index("order_lines_order_idx").on(t.orderId), index("order_lines_variant_idx").on(t.variantId)],
);

export const orderTaxLines = pgTable("order_tax_lines", {
  id: uuid("id").primaryKey().defaultRandom(),
  orderId: uuid("order_id")
    .notNull()
    .references(() => orders.id, { onDelete: "cascade" }),
  title: text("title").notNull(),
  rate: numeric("rate", { precision: 8, scale: 6 }),
  amount: money("amount").notNull(),
});

export const orderShippingLines = pgTable("order_shipping_lines", {
  id: uuid("id").primaryKey().defaultRandom(),
  orderId: uuid("order_id")
    .notNull()
    .references(() => orders.id, { onDelete: "cascade" }),
  title: text("title"),
  code: text("code"),
  originalPrice: money("original_price").notNull().default("0"),
  discountedPrice: money("discounted_price").notNull().default("0"),
});

export const orderRefunds = pgTable(
  "order_refunds",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopifyId: text("shopify_id"),
    orderId: uuid("order_id")
      .notNull()
      .references(() => orders.id, { onDelete: "cascade" }),
    refundedAt: ts("refunded_at").notNull(),
    note: text("note"),
    totalRefunded: money("total_refunded").notNull().default("0"),
    /** Refunded product value excluding tax (returns). */
    returnsAmount: money("returns_amount").notNull().default("0"),
    /** Shipping refunded, excluding tax. */
    shippingRefunded: money("shipping_refunded").notNull().default("0"),
    taxRefunded: money("tax_refunded").notNull().default("0"),
    /** Refund of a gift card sold on the order: reduces 2400, not sales. */
    giftCardRefunded: money("gift_card_refunded").notNull().default("0"),
    /** Cost of restocked units (reverses COGS). */
    cogsReversed: money("cogs_reversed").notNull().default("0"),
  },
  (t) => [uniqueIndex("order_refunds_shopify_uq").on(t.shopifyId), index("order_refunds_date_idx").on(t.refundedAt)],
);

export const orderRefundLines = pgTable("order_refund_lines", {
  id: uuid("id").primaryKey().defaultRandom(),
  refundId: uuid("refund_id")
    .notNull()
    .references(() => orderRefunds.id, { onDelete: "cascade" }),
  orderLineId: uuid("order_line_id").references(() => orderLines.id, { onDelete: "set null" }),
  quantity: integer("quantity").notNull(),
  restockType: text("restock_type"),
  subtotal: money("subtotal").notNull().default("0"),
  taxAmount: money("tax_amount").notNull().default("0"),
});

export const orderTransactions = pgTable(
  "order_transactions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopifyId: text("shopify_id"),
    orderId: uuid("order_id")
      .notNull()
      .references(() => orders.id, { onDelete: "cascade" }),
    kind: text("kind").notNull(),
    status: text("status").notNull(),
    gateway: text("gateway"),
    amount: money("amount").notNull(),
    fee: money("fee").notNull().default("0"),
    processedAt: ts("processed_at"),
  },
  (t) => [uniqueIndex("order_transactions_shopify_uq").on(t.shopifyId)],
);

export const fulfillments = pgTable(
  "fulfillments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopifyId: text("shopify_id"),
    orderId: uuid("order_id")
      .notNull()
      .references(() => orders.id, { onDelete: "cascade" }),
    status: text("status"),
    trackingCompany: text("tracking_company"),
    trackingNumber: text("tracking_number"),
    trackingUrl: text("tracking_url"),
    createdAtSource: ts("created_at_source"),
    updatedAtSource: ts("updated_at_source"),
  },
  (t) => [uniqueIndex("fulfillments_shopify_uq").on(t.shopifyId)],
);

/* ───────────────────────────── Accounting (management ledger) ───────────────────────────── */

export type AccountType = "asset" | "liability" | "equity" | "income" | "expense";

export const accounts = pgTable(
  "accounts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    code: text("code").notNull(),
    name: text("name").notNull(),
    type: text("type").$type<AccountType>().notNull(),
    /** Finer classification used by statements: bank, receivable, inventory, payable, tax_payable, revenue, cogs, opex, marketing ... */
    subtype: text("subtype").notNull(),
    cashFlowCategory: text("cash_flow_category").$type<"cash" | "operating" | "investing" | "financing">().notNull().default("operating"),
    description: text("description"),
    isSystem: boolean("is_system").notNull().default(false),
    isActive: boolean("is_active").notNull().default(true),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("accounts_code_uq").on(t.code)],
);

export const journalEntries = pgTable(
  "journal_entries",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    entryNo: text("entry_no").notNull(),
    entryDate: date("entry_date").notNull(),
    description: text("description").notNull(),
    sourceType: text("source_type").notNull(), // manual | shopify_order | shopify_refund | shopify_payment | grn | supplier_invoice | supplier_payment | expense | stock_adjustment | ...
    sourceId: text("source_id"),
    /** Distinguishes multiple postings for one source, e.g. "sale" and "payment:<txn id>". */
    sourceEvent: text("source_event").notNull().default("main"),
    status: text("status").$type<"posted" | "void">().notNull().default("posted"),
    reversalOfId: uuid("reversal_of_id"),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("journal_entries_no_uq").on(t.entryNo),
    uniqueIndex("journal_entries_source_uq").on(t.sourceType, t.sourceId, t.sourceEvent),
    index("journal_entries_date_idx").on(t.entryDate),
  ],
);

export const journalLines = pgTable(
  "journal_lines",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    journalEntryId: uuid("journal_entry_id")
      .notNull()
      .references(() => journalEntries.id, { onDelete: "cascade" }),
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id),
    debit: money("debit").notNull().default("0"),
    credit: money("credit").notNull().default("0"),
    description: text("description"),
    customerId: uuid("customer_id"),
    supplierId: uuid("supplier_id"),
    taxCode: text("tax_code"),
  },
  (t) => [
    index("journal_lines_entry_idx").on(t.journalEntryId),
    index("journal_lines_account_idx").on(t.accountId),
    check("journal_lines_nonneg_ck", sql`${t.debit} >= 0 AND ${t.credit} >= 0 AND NOT (${t.debit} > 0 AND ${t.credit} > 0)`),
  ],
);

export const taxCodes = pgTable("tax_codes", {
  id: uuid("id").primaryKey().defaultRandom(),
  code: text("code").notNull().unique(),
  name: text("name").notNull(),
  rate: numeric("rate", { precision: 6, scale: 4 }).notNull(),
  type: text("type").$type<"sales_tax" | "service_tax" | "exempt" | "out_of_scope">().notNull(),
  isActive: boolean("is_active").notNull().default(true),
  note: text("note"),
});

export const expenseCategories = pgTable("expense_categories", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull().unique(),
  accountId: uuid("account_id")
    .notNull()
    .references(() => accounts.id),
  isMarketing: boolean("is_marketing").notNull().default(false),
  isActive: boolean("is_active").notNull().default(true),
});

export const bankAccounts = pgTable("bank_accounts", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  bankName: text("bank_name"),
  accountNoMasked: text("account_no_masked"),
  currency: text("currency").notNull().default("MYR"),
  accountId: uuid("account_id")
    .notNull()
    .references(() => accounts.id),
  isActive: boolean("is_active").notNull().default(true),
  createdAt: createdAt(),
});

export const expenses = pgTable(
  "expenses",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    expenseNo: text("expense_no").notNull().unique(),
    expenseDate: date("expense_date").notNull(),
    categoryId: uuid("category_id")
      .notNull()
      .references(() => expenseCategories.id),
    payee: text("payee"),
    description: text("description").notNull(),
    amount: money("amount").notNull(), // excluding tax
    taxAmount: money("tax_amount").notNull().default("0"),
    total: money("total").notNull(),
    paymentMethod: text("payment_method").$type<"bank" | "cash" | "card" | "unpaid">().notNull().default("bank"),
    bankAccountId: uuid("bank_account_id").references(() => bankAccounts.id),
    supplierId: uuid("supplier_id").references(() => suppliers.id, { onDelete: "set null" }),
    campaignId: uuid("campaign_id"),
    orderId: uuid("order_id"),
    reference: text("reference"),
    /**
     * An unpaid expense owed to a supplier is recorded as a supplier invoice, so it sits in the payables
     * subledger and is settled through supplier payments. The expense row keeps the category, campaign and
     * order links; the ledger entry belongs to the supplier invoice.
     */
    supplierInvoiceId: uuid("supplier_invoice_id").references(() => supplierInvoices.id),
    status: text("status").$type<"posted" | "void">().notNull().default("posted"),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [index("expenses_date_idx").on(t.expenseDate), index("expenses_campaign_idx").on(t.campaignId), index("expenses_supplier_invoice_idx").on(t.supplierInvoiceId)],
);

export const bankStatementLines = pgTable(
  "bank_statement_lines",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    bankAccountId: uuid("bank_account_id")
      .notNull()
      .references(() => bankAccounts.id, { onDelete: "cascade" }),
    txnDate: date("txn_date").notNull(),
    description: text("description").notNull(),
    reference: text("reference"),
    /** Positive = money in, negative = money out. */
    amount: money("amount").notNull(),
    balance: money("balance"),
    importBatch: text("import_batch"),
    /** Hash of date+amount+description+reference+occurrence so re-importing a statement never duplicates lines. */
    dedupeHash: text("dedupe_hash").notNull(),
    status: text("status").$type<"unmatched" | "matched" | "excluded">().notNull().default("unmatched"),
    matchedJournalLineId: uuid("matched_journal_line_id").references(() => journalLines.id, { onDelete: "set null" }),
    matchedBy: uuid("matched_by").references(() => users.id, { onDelete: "set null" }),
    matchedAt: ts("matched_at"),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("bank_statement_lines_dedupe_uq").on(t.bankAccountId, t.dedupeHash)],
);

export const gatewayFeeRules = pgTable("gateway_fee_rules", {
  id: uuid("id").primaryKey().defaultRandom(),
  gateway: text("gateway").notNull().unique(), // matches Shopify transaction gateway name
  percent: numeric("percent", { precision: 6, scale: 4 }).notNull().default("0"),
  fixedFee: money("fixed_fee").notNull().default("0"),
  /** GL account that receives this gateway's customer payments: 1010 bank for direct transfers, 1020 clearing for card gateways. */
  clearingAccountCode: text("clearing_account_code").notNull().default("1020"),
  note: text("note"),
});

export type EinvoiceStatus = "draft" | "ready" | "submitted" | "valid" | "invalid" | "cancelled" | "rejection_requested";
export type EinvoiceSourceType = "month" | "refund_month" | "order" | "refund" | "supplier_invoice" | "supplier_credit_note";

/**
 * LHDN e-Invoice documents. payload is the ERP's model (src/lib/einvoice/model.ts); submitted_document is the
 * exact UBL JSON sent to MyInvois, kept as text so its hash can be checked. Once a document is submitted its
 * content cannot change (trigger jm_guard_einvoice): an invalid one is corrected and submitted again, and
 * each attempt is kept in einvoice_attempts.
 */
export const einvoiceDocuments = pgTable(
  "einvoice_documents",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    documentType: text("document_type")
      .$type<"invoice" | "credit_note" | "debit_note" | "refund_note" | "self_billed_invoice" | "self_billed_credit_note" | "self_billed_debit_note" | "self_billed_refund_note">()
      .notNull(),
    isConsolidated: boolean("is_consolidated").notNull().default(false),
    sourceType: text("source_type").$type<EinvoiceSourceType>().notNull(),
    sourceId: text("source_id"),
    codeNumber: text("code_number"),
    periodStart: date("period_start"),
    periodEnd: date("period_end"),
    payload: jsonb("payload").notNull(),
    /** Local validation result: [{ level, field, message }]. */
    issues: jsonb("issues").notNull().default([]),
    currency: text("currency").notNull().default("MYR"),
    totalPayable: money("total_payable"),
    status: text("status").$type<EinvoiceStatus>().notNull().default("draft"),
    /** The note's first original e-Invoice, when that e-Invoice is in the ERP. */
    originalDocumentId: uuid("original_document_id"),
    environment: text("environment").$type<"sandbox" | "production">(),
    submittedDocument: text("submitted_document"),
    documentHash: text("document_hash"),
    issuedAt: ts("issued_at"),
    submittedAt: ts("submitted_at"),
    submittedBy: uuid("submitted_by").references(() => users.id, { onDelete: "set null" }),
    submissionUid: text("submission_uid"),
    externalUuid: text("external_uuid"),
    longId: text("long_id"),
    validatedAt: ts("validated_at"),
    cancelledAt: ts("cancelled_at"),
    statusReason: text("status_reason"),
    error: text("error"),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("einvoice_source_uq").on(t.documentType, t.sourceType, t.sourceId),
    uniqueIndex("einvoice_code_number_uq").on(t.codeNumber),
    index("einvoice_status_idx").on(t.status),
    index("einvoice_external_uuid_idx").on(t.externalUuid),
  ],
);

/** One call to MyInvois "Submit Documents" (up to 100 documents). */
export const einvoiceSubmissions = pgTable(
  "einvoice_submissions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    environment: text("environment").$type<"sandbox" | "production">().notNull(),
    submissionUid: text("submission_uid"),
    status: text("status").$type<"sending" | "in_progress" | "valid" | "partially_valid" | "invalid" | "failed">().notNull().default("sending"),
    documentCount: integer("document_count").notNull(),
    response: jsonb("response"),
    error: text("error"),
    submittedBy: uuid("submitted_by").references(() => users.id, { onDelete: "set null" }),
    submittedAt: createdAt(),
    lastCheckedAt: ts("last_checked_at"),
  },
  (t) => [uniqueIndex("einvoice_submissions_uid_uq").on(t.submissionUid)],
);

/** Every submission of every document, including rejected ones, as evidence of what was sent and what LHDN said. */
export const einvoiceAttempts = pgTable(
  "einvoice_attempts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    documentId: uuid("document_id")
      .notNull()
      .references(() => einvoiceDocuments.id),
    submissionId: uuid("submission_id")
      .notNull()
      .references(() => einvoiceSubmissions.id),
    environment: text("environment").$type<"sandbox" | "production">().notNull(),
    codeNumber: text("code_number").notNull(),
    documentHash: text("document_hash").notNull(),
    externalUuid: text("external_uuid"),
    status: text("status").$type<"rejected" | "submitted" | "valid" | "invalid" | "cancelled">().notNull(),
    errors: jsonb("errors"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("einvoice_attempts_doc_idx").on(t.documentId)],
);

/* ───────────────────────────── Withholding tax ───────────────────────────── */

/** What the rate applies to: the whole amount, or only the part for services performed in Malaysia. */
export type WithholdingBase = "gross" | "services_in_malaysia";

/**
 * Withholding tax codes, each with its rate, the section of the Income Tax Act 1967 it comes from, the form it is
 * remitted on, and where the rate was confirmed. Nothing is assumed: the user enters or confirms each code.
 */
export const withholdingTaxCodes = pgTable("withholding_tax_codes", {
  id: uuid("id").primaryKey().defaultRandom(),
  code: text("code").notNull().unique(),
  label: text("label").notNull(),
  section: text("section").notNull(),
  ratePct: numeric("rate_pct", { precision: 6, scale: 3 }).notNull(),
  base: text("base").$type<WithholdingBase>().notNull().default("gross"),
  form: text("form").notNull(),
  source: text("source").notNull(),
  active: boolean("active").notNull().default(true),
  confirmedBy: uuid("confirmed_by").references(() => users.id, { onDelete: "set null" }),
  confirmedAt: timestamp("confirmed_at", { withTimezone: true }).notNull().defaultNow(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const withholdingRemittances = pgTable("withholding_remittances", {
  id: uuid("id").primaryKey().defaultRandom(),
  remittanceNo: text("remittance_no").notNull().unique(),
  form: text("form").notNull(),
  paymentDate: date("payment_date").notNull(),
  bankAccountId: uuid("bank_account_id")
    .notNull()
    .references(() => bankAccounts.id),
  amountMyr: money("amount_myr").notNull(),
  /** LHDN's receipt or e-WHT reference. */
  reference: text("reference"),
  note: text("note"),
  status: text("status").$type<"posted" | "void">().notNull().default("posted"),
  voidedAt: timestamp("voided_at", { withTimezone: true }),
  voidedBy: uuid("voided_by").references(() => users.id, { onDelete: "set null" }),
  voidReason: text("void_reason"),
  createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
  createdAt: createdAt(),
});

/**
 * Withholding tax on one supplier invoice. The code's rate and form are copied when the line is entered, so a
 * later change to the code does not alter it. Once the invoice is posted the line is fixed (a database trigger),
 * apart from the remittance that pays it.
 */
export const supplierInvoiceWithholdings = pgTable(
  "supplier_invoice_withholdings",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    supplierInvoiceId: uuid("supplier_invoice_id")
      .notNull()
      .references(() => supplierInvoices.id, { onDelete: "cascade" }),
    codeId: uuid("code_id")
      .notNull()
      .references(() => withholdingTaxCodes.id),
    code: text("code").notNull(),
    section: text("section").notNull(),
    form: text("form").notNull(),
    /** Ringgit the rate applies to. */
    baseMyr: money("base_myr").notNull(),
    ratePct: numeric("rate_pct", { precision: 6, scale: 3 }).notNull(),
    amountMyr: money("amount_myr").notNull(),
    /** Why the rate differs from the code's, e.g. a double tax agreement and the certificate of residence held. */
    rateNote: text("rate_note"),
    /** The date the amount was credited to the supplier (the invoice date, set on posting). */
    creditedOn: date("credited_on"),
    /** LHDN's deadline: one month after paying or crediting. */
    dueOn: date("due_on"),
    remittanceId: uuid("remittance_id").references(() => withholdingRemittances.id),
    createdAt: createdAt(),
  },
  (t) => [index("supplier_invoice_withholdings_inv_idx").on(t.supplierInvoiceId), index("supplier_invoice_withholdings_rem_idx").on(t.remittanceId)],
);

/* ───────────────────────────── Fixed assets ───────────────────────────── */

export const assetCategories = pgTable("asset_categories", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull().unique(),
  costAccountId: uuid("cost_account_id")
    .notNull()
    .references(() => accounts.id),
  accumulatedAccountId: uuid("accumulated_account_id")
    .notNull()
    .references(() => accounts.id),
  expenseAccountId: uuid("expense_account_id")
    .notNull()
    .references(() => accounts.id),
  defaultLifeMonths: integer("default_life_months").notNull(),
  isActive: boolean("is_active").notNull().default(true),
  /**
   * Capital allowance rates for the class of asset (Schedule 3, Income Tax Act 1967), entered by the user and
   * confirmed with the tax agent: nothing is assumed. Null until set; the tax computation refuses to finalise
   * while an asset in use has a category without rates.
   */
  caInitialPct: numeric("ca_initial_pct", { precision: 5, scale: 2 }),
  caAnnualPct: numeric("ca_annual_pct", { precision: 5, scale: 2 }),
  /** Most qualifying expenditure allowed per asset (e.g. a restricted motor car), if any. */
  caQeCap: money("ca_qe_cap"),
  createdAt: createdAt(),
});

/**
 * One row per asset. Cost and accumulated depreciation are tracked here and in the ledger; the fixed-asset
 * reconciliation compares the two. Funding says how the cost reached the ledger:
 *   bank             the asset's own entry: Dr cost / Cr bank
 *   supplier_invoice the linked supplier-invoice line already posted Dr cost / Cr payables
 *   existing         already in the ledger from entries made before the register (no entry)
 *   opening          brought in at go-live: Dr cost, Cr accumulated depreciation, Cr opening balance equity
 */
export const fixedAssets = pgTable(
  "fixed_assets",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    assetNo: text("asset_no").notNull().unique(),
    name: text("name").notNull(),
    description: text("description"),
    categoryId: uuid("category_id")
      .notNull()
      .references(() => assetCategories.id),
    serialNo: text("serial_no"),
    location: text("location"),
    supplierId: uuid("supplier_id").references(() => suppliers.id, { onDelete: "set null" }),
    acquisitionDate: date("acquisition_date").notNull(),
    /** First day of the first month depreciated. */
    depreciationStart: date("depreciation_start").notNull(),
    cost: money("cost").notNull(),
    residualValue: money("residual_value").notNull().default("0"),
    usefulLifeMonths: integer("useful_life_months").notNull(),
    /** Depreciation charged before the asset entered the register ("existing" and "opening" funding). */
    openingAccumulated: money("opening_accumulated").notNull().default("0"),
    /** Month (first day) up to which openingAccumulated was charged; the schedule continues from the month after. */
    openingThrough: date("opening_through"),
    funding: text("funding").$type<"bank" | "supplier_invoice" | "existing" | "opening">().notNull(),
    bankAccountId: uuid("bank_account_id").references(() => bankAccounts.id),
    supplierInvoiceLineId: uuid("supplier_invoice_line_id").references(() => supplierInvoiceLines.id),
    status: text("status").$type<"active" | "disposed" | "cancelled">().notNull().default("active"),
    disposalDate: date("disposal_date"),
    disposalProceeds: money("disposal_proceeds"),
    disposalNote: text("disposal_note"),
    /**
     * Residual expenditure for tax brought into the first tax computation made in the ERP, from the tax agent's
     * last computation. Needed for an asset bought before that year; later years carry it forward themselves.
     */
    taxResidualBf: money("tax_residual_bf"),
    /** Claimed as a small value asset (100% special allowance) in the year of purchase, within the limits for the year. */
    taxSmallValue: boolean("tax_small_value").notNull().default(false),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("fixed_assets_si_line_uq").on(t.supplierInvoiceLineId).where(sql`${t.status} <> 'cancelled'`),
    index("fixed_assets_category_idx").on(t.categoryId),
    check("fixed_assets_cost_ck", sql`${t.cost} > 0 AND ${t.residualValue} >= 0 AND ${t.residualValue} < ${t.cost} AND ${t.usefulLifeMonths} > 0`),
  ],
);

/** A month's depreciation: one journal entry (source "depreciation"), with each asset's share in the lines. */
export const depreciationRuns = pgTable(
  "depreciation_runs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** First day of the month depreciated. */
    period: date("period").notNull(),
    status: text("status").$type<"posted" | "reversed">().notNull().default("posted"),
    total: money("total").notNull(),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    reversedAt: ts("reversed_at"),
  },
  (t) => [uniqueIndex("depreciation_runs_period_uq").on(t.period).where(sql`${t.status} = 'posted'`)],
);

export const depreciationLines = pgTable(
  "depreciation_lines",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** A monthly run, or null for the catch-up charged when an asset is disposed of. */
    runId: uuid("run_id").references(() => depreciationRuns.id),
    assetId: uuid("asset_id")
      .notNull()
      .references(() => fixedAssets.id),
    /** Last month (first day) this line brings the asset's depreciation up to. */
    throughPeriod: date("through_period").notNull(),
    amount: money("amount").notNull(),
    /** False once the run it belongs to is reversed. */
    isActive: boolean("is_active").notNull().default(true),
    createdAt: createdAt(),
  },
  (t) => [index("depreciation_lines_asset_idx").on(t.assetId), index("depreciation_lines_run_idx").on(t.runId)],
);

/* ───────────────────────────── Exchange rates ───────────────────────────── */

/** Ringgit per 1 unit of a foreign currency on a date, entered or imported (e.g. from Bank Negara's published rates). */
export const exchangeRates = pgTable(
  "exchange_rates",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    currency: text("currency").notNull(),
    rateDate: date("rate_date").notNull(),
    rate: numeric("rate", { precision: 14, scale: 6 }).notNull(),
    source: text("source").$type<"manual" | "import">().notNull().default("manual"),
    note: text("note"),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("exchange_rates_uq").on(t.currency, t.rateDate)],
);

/**
 * A period-end revaluation of open foreign-currency payables at the closing rate. The adjustment is posted on the
 * period end and reversed on the next day, so documents keep the ringgit they were booked at and settlement still
 * realises the full exchange difference against that.
 */
export const fxRevaluations = pgTable(
  "fx_revaluations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    runNo: text("run_no").notNull().unique(),
    periodEnd: date("period_end").notNull(),
    reversalDate: date("reversal_date").notNull(),
    status: text("status").$type<"posted" | "cancelled">().notNull().default("posted"),
    /** Net adjustment: positive is an unrealised gain, negative a loss. */
    netMyr: money("net_myr").notNull(),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    cancelledAt: ts("cancelled_at"),
    cancelledBy: uuid("cancelled_by").references(() => users.id, { onDelete: "set null" }),
    cancelReason: text("cancel_reason"),
  },
  (t) => [uniqueIndex("fx_revaluations_period_uq").on(t.periodEnd).where(sql`${t.status} = 'posted'`)],
);

export const fxRevaluationLines = pgTable(
  "fx_revaluation_lines",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    revaluationId: uuid("revaluation_id")
      .notNull()
      .references(() => fxRevaluations.id, { onDelete: "cascade" }),
    kind: text("kind").$type<"invoice" | "credit_note">().notNull(),
    supplierId: uuid("supplier_id")
      .notNull()
      .references(() => suppliers.id),
    supplierInvoiceId: uuid("supplier_invoice_id").references(() => supplierInvoices.id),
    creditNoteId: uuid("credit_note_id").references(() => supplierCreditNotes.id),
    documentNo: text("document_no").notNull(),
    currency: text("currency").notNull(),
    bookedRate: numeric("booked_rate", { precision: 14, scale: 6 }).notNull(),
    closingRate: numeric("closing_rate", { precision: 14, scale: 6 }).notNull(),
    rateDate: date("rate_date").notNull(),
    /** Open amount in the document currency at the period end. */
    openForeign: money("open_foreign").notNull(),
    bookedMyr: money("booked_myr").notNull(),
    revaluedMyr: money("revalued_myr").notNull(),
    /** Change to what is owed to the supplier: positive raises the payable (a loss), negative lowers it (a gain). */
    payableChangeMyr: money("payable_change_myr").notNull(),
  },
  (t) => [index("fx_revaluation_lines_run_idx").on(t.revaluationId)],
);

/* ───────────────────────────── Marketing & social ───────────────────────────── */

export const campaigns = pgTable(
  "campaigns",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    code: text("code").notNull(),
    name: text("name").notNull(),
    objective: text("objective"),
    channels: text("channels").array().notNull().default(sql`'{}'::text[]`),
    startDate: date("start_date").notNull(),
    endDate: date("end_date"),
    budget: money("budget").notNull().default("0"),
    targetAudience: text("target_audience"),
    status: text("status").$type<"planned" | "active" | "completed" | "cancelled">().notNull().default("planned"),
    /** Orders whose last-visit utm_campaign equals this value are attributed to the campaign. */
    utmCampaign: text("utm_campaign"),
    /** Orders using any of these discount codes are attributed to the campaign. */
    discountCodes: text("discount_codes").array().notNull().default(sql`'{}'::text[]`),
    /** Buffer tag IDs whose posts belong to the campaign. */
    bufferTagIds: text("buffer_tag_ids").array().notNull().default(sql`'{}'::text[]`),
    notes: text("notes"),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("campaigns_code_uq").on(t.code)],
);

export const campaignProducts = pgTable(
  "campaign_products",
  {
    campaignId: uuid("campaign_id")
      .notNull()
      .references(() => campaigns.id, { onDelete: "cascade" }),
    productId: uuid("product_id")
      .notNull()
      .references(() => products.id, { onDelete: "cascade" }),
  },
  (t) => [primaryKey({ columns: [t.campaignId, t.productId] })],
);

export const campaignTraffic = pgTable(
  "campaign_traffic",
  {
    campaignId: uuid("campaign_id")
      .notNull()
      .references(() => campaigns.id, { onDelete: "cascade" }),
    trafficDate: date("traffic_date").notNull(),
    sessions: integer("sessions").notNull().default(0),
    source: text("source").$type<"shopifyql" | "csv" | "manual">().notNull(),
  },
  (t) => [primaryKey({ columns: [t.campaignId, t.trafficDate] })],
);

export const socialChannels = pgTable(
  "social_channels",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    bufferId: text("buffer_id"),
    service: text("service").notNull(), // instagram | facebook | tiktok | threads | pinterest | ...
    name: text("name").notNull(),
    displayName: text("display_name"),
    avatar: text("avatar"),
    isDisconnected: boolean("is_disconnected").notNull().default(false),
    isLocked: boolean("is_locked").notNull().default(false),
    timezone: text("timezone"),
    syncedAt: ts("synced_at"),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("social_channels_buffer_uq").on(t.bufferId)],
);

export const socialPosts = pgTable(
  "social_posts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    bufferId: text("buffer_id"),
    channelId: uuid("channel_id")
      .notNull()
      .references(() => socialChannels.id, { onDelete: "cascade" }),
    status: text("status").notNull(),
    text: text("text"),
    postType: text("post_type"), // post | reel | story | carousel | short | ...
    mediaType: text("media_type"), // image | video | document | text
    via: text("via"),
    dueAt: ts("due_at"),
    sentAt: ts("sent_at"),
    createdAtSource: ts("created_at_source"),
    externalLink: text("external_link"),
    tagIds: text("tag_ids").array().notNull().default(sql`'{}'::text[]`),
    tagNames: text("tag_names").array().notNull().default(sql`'{}'::text[]`),
    campaignId: uuid("campaign_id").references(() => campaigns.id, { onDelete: "set null" }),
    // Latest metric values (null = not reported by Buffer for this network)
    reactions: integer("reactions"),
    likes: integer("likes"),
    comments: integer("comments"),
    shares: integer("shares"),
    reposts: integer("reposts"),
    saves: integer("saves"),
    reach: integer("reach"),
    impressions: integer("impressions"),
    views: integer("views"),
    clicks: integer("clicks"),
    follows: integer("follows"),
    engagementRate: numeric("engagement_rate", { precision: 8, scale: 4 }),
    metrics: jsonb("metrics").$type<{ type: string; value: number; unit?: string }[]>(),
    metricsUpdatedAt: ts("metrics_updated_at"),
    source: text("source").$type<"buffer" | "csv">().notNull().default("buffer"),
    syncedAt: ts("synced_at"),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("social_posts_buffer_uq").on(t.bufferId), index("social_posts_sent_idx").on(t.sentAt), index("social_posts_channel_idx").on(t.channelId)],
);

export const socialPostProducts = pgTable(
  "social_post_products",
  {
    postId: uuid("post_id")
      .notNull()
      .references(() => socialPosts.id, { onDelete: "cascade" }),
    productId: uuid("product_id")
      .notNull()
      .references(() => products.id, { onDelete: "cascade" }),
    matchedBy: text("matched_by").$type<"link" | "title" | "manual">().notNull(),
  },
  (t) => [primaryKey({ columns: [t.postId, t.productId] })],
);

export const socialMetricSnapshots = pgTable(
  "social_metric_snapshots",
  {
    postId: uuid("post_id")
      .notNull()
      .references(() => socialPosts.id, { onDelete: "cascade" }),
    capturedOn: date("captured_on").notNull(),
    metrics: jsonb("metrics").notNull(),
  },
  (t) => [primaryKey({ columns: [t.postId, t.capturedOn] })],
);

export const socialFollowerSnapshots = pgTable(
  "social_follower_snapshots",
  {
    channelId: uuid("channel_id")
      .notNull()
      .references(() => socialChannels.id, { onDelete: "cascade" }),
    snapshotDate: date("snapshot_date").notNull(),
    followers: integer("followers").notNull(),
    source: text("source").$type<"manual" | "csv">().notNull(),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.channelId, t.snapshotDate] })],
);

/* ───────────────────────────── Reports & AI ───────────────────────────── */

export const reportRuns = pgTable(
  "report_runs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    reportType: text("report_type").$type<"daily" | "weekly" | "monthly" | "custom">().notNull(),
    periodStart: date("period_start").notNull(),
    periodEnd: date("period_end").notNull(),
    status: text("status").$type<"generating" | "ready" | "failed">().notNull().default("generating"),
    data: jsonb("data"),
    error: text("error"),
    emailedTo: text("emailed_to").array(),
    generatedBy: uuid("generated_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("report_runs_period_uq").on(t.reportType, t.periodStart, t.periodEnd), index("report_runs_created_idx").on(t.createdAt)],
);

export const aiConversations = pgTable(
  "ai_conversations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("ai_conversations_user_idx").on(t.userId, t.updatedAt)],
);

export const aiMessages = pgTable(
  "ai_messages",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => aiConversations.id, { onDelete: "cascade" }),
    role: text("role").$type<"user" | "assistant">().notNull(),
    /** Plain-text rendering shown in the UI. */
    text: text("text").notNull(),
    /** Full Messages API content blocks for this turn (assistant tool calls and the user tool results). */
    apiMessages: jsonb("api_messages").notNull(),
    /** Tool calls made while answering, with the data sources each one read. */
    toolCalls: jsonb("tool_calls"),
    usage: jsonb("usage"),
    createdAt: createdAt(),
  },
  (t) => [index("ai_messages_conversation_idx").on(t.conversationId, t.createdAt)],
);

/* ───────────────────────────── HR & payroll ───────────────────────────── */

export type Residency = "citizen" | "permanent_resident" | "foreign";
/** LHDN MTD categories: 1 single; 2 married, spouse not working; 3 married with working spouse, divorced or widowed. */
export type PcbCategory = 1 | 2 | 3;
export type EmployeeStatus = "active" | "resigned" | "terminated" | "retired";

export const employees = pgTable(
  "employees",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    employeeNo: text("employee_no").notNull(),
    fullName: text("full_name").notNull(),
    preferredName: text("preferred_name"),
    /** ERP login used for self-service (own payslips, leave and claims). */
    userId: uuid("user_id").references(() => users.id, { onDelete: "set null" }),
    workEmail: text("work_email"),
    phone: text("phone"),
    department: text("department"),
    position: text("position"),
    employmentType: text("employment_type").$type<"permanent" | "contract" | "part_time" | "intern">().notNull().default("permanent"),
    status: text("status").$type<EmployeeStatus>().notNull().default("active"),
    hireDate: date("hire_date").notNull(),
    confirmationDate: date("confirmation_date"),
    terminationDate: date("termination_date"),
    terminationReason: text("termination_reason"),
    /** Needed for age-based EPF, SOCSO and EIS rules. */
    dateOfBirth: date("date_of_birth"),
    gender: text("gender").$type<"female" | "male">(),
    residency: text("residency").$type<Residency>().notNull().default("citizen"),
    /** Last 4 characters of the IC / passport number, for display and search; the full number is encrypted in `pii`. */
    identityLast4: text("identity_last4"),
    /** AES-256-GCM encrypted JSON: IC/passport, income tax no., EPF/SOCSO nos., bank details, address, emergency contact. */
    pii: text("pii"),
    basicSalary: money("basic_salary").notNull().default("0"),
    paymentMethod: text("payment_method").$type<"bank_transfer" | "cash" | "cheque">().notNull().default("bank_transfer"),
    epfEnabled: boolean("epf_enabled").notNull().default(true),
    /** Optional higher rates (percent) the employee or employer elected; null uses the statutory rate. */
    epfEmployeeRate: numeric("epf_employee_rate", { precision: 5, scale: 2 }),
    epfEmployerRate: numeric("epf_employer_rate", { precision: 5, scale: 2 }),
    socsoEnabled: boolean("socso_enabled").notNull().default(true),
    /** auto: first category below 60, second category from 60; or forced. */
    socsoCategory: text("socso_category").$type<"auto" | "first" | "second">().notNull().default("auto"),
    eisEnabled: boolean("eis_enabled").notNull().default(true),
    lindungEnabled: boolean("lindung_enabled").notNull().default(true),
    hrdEnabled: boolean("hrd_enabled").notNull().default(true),
    pcbEnabled: boolean("pcb_enabled").notNull().default(true),
    taxResident: boolean("tax_resident").notNull().default(true),
    pcbCategory: integer("pcb_category").$type<PcbCategory>().notNull().default(1),
    /** Child relief units as defined in the LHDN MTD specification (e.g. 1 per child under 18). */
    childReliefUnits: integer("child_relief_units").notNull().default(0),
    disabled: boolean("disabled").notNull().default(false),
    spouseDisabled: boolean("spouse_disabled").notNull().default(false),
    /** Monthly zakat deducted through payroll (offsets MTD). */
    zakatMonthly: money("zakat_monthly").notNull().default("0"),
    /** Income from a previous employer in the same year (Borang TP3), for MTD. */
    tp3Year: integer("tp3_year"),
    tp3Gross: money("tp3_gross").notNull().default("0"),
    tp3Epf: money("tp3_epf").notNull().default("0"),
    tp3Pcb: money("tp3_pcb").notNull().default("0"),
    tp3Zakat: money("tp3_zakat").notNull().default("0"),
    notes: text("notes"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("employees_no_uq").on(t.employeeNo),
    uniqueIndex("employees_user_uq").on(t.userId),
    index("employees_status_idx").on(t.status),
    check("employees_pcb_category_ck", sql`${t.pcbCategory} IN (1, 2, 3)`),
    check("employees_salary_ck", sql`${t.basicSalary} >= 0`),
  ],
);

/**
 * Catalogue of pay items. Flags decide which statutory wage bases an item counts towards; they are
 * editable because treatment depends on the nature of the payment.
 */
export const payItemTypes = pgTable("pay_item_types", {
  id: uuid("id").primaryKey().defaultRandom(),
  code: text("code").notNull().unique(),
  name: text("name").notNull(),
  /** earning: adds to gross pay. deduction: reduces net pay after statutory deductions. relief: not paid; a TP1 relief claim for MTD only. */
  kind: text("kind").$type<"earning" | "deduction" | "relief">().notNull(),
  epf: boolean("epf").notNull().default(false),
  socso: boolean("socso").notNull().default(false),
  eis: boolean("eis").notNull().default(false),
  hrd: boolean("hrd").notNull().default(false),
  /** normal: regular remuneration; additional: bonus, arrears and other irregular pay; exempt: not taxable. */
  pcb: text("pcb").$type<"normal" | "additional" | "exempt">().notNull().default("normal"),
  /** Ledger account: expense for earnings, receivable/liability for deductions. */
  accountCode: text("account_code").notNull(),
  isSystem: boolean("is_system").notNull().default(false),
  isActive: boolean("is_active").notNull().default(true),
  note: text("note"),
});

export const employeeRecurringItems = pgTable(
  "employee_recurring_items",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    employeeId: uuid("employee_id")
      .notNull()
      .references(() => employees.id, { onDelete: "cascade" }),
    itemTypeId: uuid("item_type_id")
      .notNull()
      .references(() => payItemTypes.id),
    description: text("description"),
    amount: money("amount").notNull(),
    startDate: date("start_date"),
    endDate: date("end_date"),
    createdAt: createdAt(),
  },
  (t) => [index("employee_recurring_items_emp_idx").on(t.employeeId)],
);

export const leaveTypes = pgTable("leave_types", {
  id: uuid("id").primaryKey().defaultRandom(),
  code: text("code").notNull().unique(),
  name: text("name").notNull(),
  paid: boolean("paid").notNull().default(true),
  /** Days per year by completed years of service, e.g. [{minYears:0,days:8},{minYears:2,days:12}]. null = no fixed entitlement. */
  entitlement: jsonb("entitlement").$type<{ minYears: number; days: number }[] | null>(),
  /** Pro-rate the entitlement in the years an employee joins or leaves. */
  prorate: boolean("prorate").notNull().default(false),
  /** Count calendar days (e.g. maternity) instead of working days. */
  calendarDays: boolean("calendar_days").notNull().default(false),
  carryForwardMax: numeric("carry_forward_max", { precision: 5, scale: 1 }).notNull().default("0"),
  gender: text("gender").$type<"female" | "male">(),
  isActive: boolean("is_active").notNull().default(true),
  sortOrder: integer("sort_order").notNull().default(0),
  note: text("note"),
});

export const publicHolidays = pgTable("public_holidays", {
  id: uuid("id").primaryKey().defaultRandom(),
  holidayDate: date("holiday_date").notNull().unique(),
  name: text("name").notNull(),
  createdAt: createdAt(),
});

export const leaveRequests = pgTable(
  "leave_requests",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    employeeId: uuid("employee_id")
      .notNull()
      .references(() => employees.id, { onDelete: "cascade" }),
    leaveTypeId: uuid("leave_type_id")
      .notNull()
      .references(() => leaveTypes.id),
    startDate: date("start_date").notNull(),
    endDate: date("end_date").notNull(),
    halfDay: text("half_day").$type<"am" | "pm">(),
    days: numeric("days", { precision: 5, scale: 1 }).notNull(),
    reason: text("reason"),
    status: text("status").$type<"pending" | "approved" | "rejected" | "cancelled">().notNull().default("pending"),
    decidedBy: uuid("decided_by").references(() => users.id, { onDelete: "set null" }),
    decidedAt: ts("decided_at"),
    decisionNote: text("decision_note"),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [
    index("leave_requests_emp_idx").on(t.employeeId, t.startDate),
    index("leave_requests_status_idx").on(t.status),
    check("leave_requests_dates_ck", sql`${t.endDate} >= ${t.startDate}`),
  ],
);

/** Opening balances, carry-forward and manual corrections (positive adds days, negative removes). */
export const leaveAdjustments = pgTable(
  "leave_adjustments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    employeeId: uuid("employee_id")
      .notNull()
      .references(() => employees.id, { onDelete: "cascade" }),
    leaveTypeId: uuid("leave_type_id")
      .notNull()
      .references(() => leaveTypes.id),
    year: integer("year").notNull(),
    days: numeric("days", { precision: 5, scale: 1 }).notNull(),
    reason: text("reason").notNull(),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [index("leave_adjustments_emp_idx").on(t.employeeId, t.year)],
);

export const expenseClaims = pgTable(
  "expense_claims",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    claimNo: text("claim_no").notNull().unique(),
    employeeId: uuid("employee_id")
      .notNull()
      .references(() => employees.id, { onDelete: "cascade" }),
    expenseDate: date("expense_date").notNull(),
    categoryId: uuid("category_id")
      .notNull()
      .references(() => expenseCategories.id),
    description: text("description").notNull(),
    amount: money("amount").notNull(),
    receiptRef: text("receipt_ref"),
    status: text("status").$type<"submitted" | "approved" | "rejected" | "paid" | "cancelled">().notNull().default("submitted"),
    decidedBy: uuid("decided_by").references(() => users.id, { onDelete: "set null" }),
    decidedAt: ts("decided_at"),
    decisionNote: text("decision_note"),
    /** payroll: reimbursed in a payroll run; direct: paid from a bank account. */
    paidVia: text("paid_via").$type<"payroll" | "direct">(),
    payrollRunId: uuid("payroll_run_id"),
    paidAt: ts("paid_at"),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [index("expense_claims_emp_idx").on(t.employeeId), index("expense_claims_status_idx").on(t.status), check("expense_claims_amount_ck", sql`${t.amount} > 0`)],
);

/**
 * Effective-dated statutory parameters (EPF, SOCSO, EIS, LINDUNG 24 Jam, HRD levy, MTD).
 * A payroll run uses the latest set effective on or before the end of its month and keeps a copy.
 * A run cannot be approved until its rule set has been verified against the official tables.
 */
export const statutoryRuleSets = pgTable("statutory_rule_sets", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  effectiveFrom: date("effective_from").notNull().unique(),
  rules: jsonb("rules").notNull(),
  sources: text("sources"),
  status: text("status").$type<"draft" | "verified">().notNull().default("draft"),
  verifiedBy: uuid("verified_by").references(() => users.id, { onDelete: "set null" }),
  verifiedAt: ts("verified_at"),
  verificationNote: text("verification_note"),
  createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export type PayrollRunStatus = "draft" | "approved" | "paid" | "void";

export const payrollRuns = pgTable(
  "payroll_runs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    runNo: text("run_no").notNull().unique(),
    periodYear: integer("period_year").notNull(),
    periodMonth: integer("period_month").notNull(),
    payDate: date("pay_date").notNull(),
    status: text("status").$type<PayrollRunStatus>().notNull().default("draft"),
    ruleSetId: uuid("rule_set_id").references(() => statutoryRuleSets.id),
    /** Copy of the rules used, so later edits to the rule set never change a past run. */
    ruleSnapshot: jsonb("rule_snapshot"),
    ruleSetVerified: boolean("rule_set_verified").notNull().default(false),
    totalGross: money("total_gross").notNull().default("0"),
    totalNet: money("total_net").notNull().default("0"),
    totalEmployerCost: money("total_employer_cost").notNull().default("0"),
    employeeCount: integer("employee_count").notNull().default(0),
    notes: text("notes"),
    computedAt: ts("computed_at"),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    approvedBy: uuid("approved_by").references(() => users.id, { onDelete: "set null" }),
    approvedAt: ts("approved_at"),
    journalEntryId: uuid("journal_entry_id"),
    paidAt: ts("paid_at"),
    paidBankAccountId: uuid("paid_bank_account_id").references(() => bankAccounts.id),
    /** Statutory remittances recorded against this run: { epf: { date, entryId, reference }, ... }. */
    remittances: jsonb("remittances").$type<Record<string, { date: string; entryId: string; reference?: string | null; amount: string }>>().notNull().default({}),
    voidReason: text("void_reason"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("payroll_runs_period_uq").on(t.periodYear, t.periodMonth).where(sql`${t.status} <> 'void'`),
    check("payroll_runs_month_ck", sql`${t.periodMonth} BETWEEN 1 AND 12`),
  ],
);

export const payrollItems = pgTable(
  "payroll_items",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    runId: uuid("run_id")
      .notNull()
      .references(() => payrollRuns.id, { onDelete: "cascade" }),
    employeeId: uuid("employee_id")
      .notNull()
      .references(() => employees.id),
    /** Employee details as at the run (name, number, residency, age, MTD category ...). */
    profile: jsonb("profile").notNull(),
    daysInMonth: integer("days_in_month").notNull(),
    daysPaid: integer("days_paid").notNull(),
    unpaidLeaveDays: numeric("unpaid_leave_days", { precision: 5, scale: 1 }).notNull().default("0"),
    basicSalary: money("basic_salary").notNull(),
    grossPay: money("gross_pay").notNull().default("0"),
    totalDeductions: money("total_deductions").notNull().default("0"),
    netPay: money("net_pay").notNull().default("0"),
    reimbursements: money("reimbursements").notNull().default("0"),
    epfWage: money("epf_wage").notNull().default("0"),
    socsoWage: money("socso_wage").notNull().default("0"),
    eisWage: money("eis_wage").notNull().default("0"),
    hrdWage: money("hrd_wage").notNull().default("0"),
    epfEmployee: money("epf_employee").notNull().default("0"),
    epfEmployer: money("epf_employer").notNull().default("0"),
    socsoEmployee: money("socso_employee").notNull().default("0"),
    socsoEmployer: money("socso_employer").notNull().default("0"),
    eisEmployee: money("eis_employee").notNull().default("0"),
    eisEmployer: money("eis_employer").notNull().default("0"),
    lindungEmployee: money("lindung_employee").notNull().default("0"),
    hrdLevy: money("hrd_levy").notNull().default("0"),
    grossNormal: money("gross_normal").notNull().default("0"),
    grossAdditional: money("gross_additional").notNull().default("0"),
    epfOnAdditional: money("epf_on_additional").notNull().default("0"),
    reliefs: money("reliefs").notNull().default("0"),
    pcb: money("pcb").notNull().default("0"),
    pcbAdditional: money("pcb_additional").notNull().default("0"),
    /** A figure from LHDN (e.g. the e-PCB calculator) that replaces the computed MTD. */
    pcbOverride: money("pcb_override"),
    zakat: money("zakat").notNull().default("0"),
    otherDeductions: money("other_deductions").notNull().default("0"),
    employerCost: money("employer_cost").notNull().default("0"),
    /** Step-by-step statutory working, shown on screen so every figure can be checked. */
    trace: jsonb("trace"),
    warnings: jsonb("warnings").$type<string[]>().notNull().default([]),
    notes: text("notes"),
  },
  (t) => [uniqueIndex("payroll_items_run_emp_uq").on(t.runId, t.employeeId), index("payroll_items_emp_idx").on(t.employeeId)],
);

export const payrollItemLines = pgTable(
  "payroll_item_lines",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    itemId: uuid("item_id")
      .notNull()
      .references(() => payrollItems.id, { onDelete: "cascade" }),
    itemTypeId: uuid("item_type_id").references(() => payItemTypes.id),
    code: text("code").notNull(),
    description: text("description").notNull(),
    kind: text("kind").$type<"earning" | "deduction" | "relief">().notNull(),
    amount: money("amount").notNull(),
    epf: boolean("epf").notNull(),
    socso: boolean("socso").notNull(),
    eis: boolean("eis").notNull(),
    hrd: boolean("hrd").notNull(),
    pcb: text("pcb").$type<"normal" | "additional" | "exempt">().notNull(),
    accountCode: text("account_code").notNull(),
    /** basic | recurring | manual | claim | unpaid_leave */
    source: text("source").notNull(),
    sourceId: uuid("source_id"),
    sortOrder: integer("sort_order").notNull().default(0),
  },
  (t) => [index("payroll_item_lines_item_idx").on(t.itemId)],
);

/* ───────────────────────────── Approvals ───────────────────────────── */

export const APPROVAL_TYPES = [
  "manual_journal",
  "journal_reversal",
  "expense",
  "expense_void",
  "supplier_invoice",
  "supplier_invoice_void",
  "supplier_payment",
  "supplier_payment_void",
] as const;
export type ApprovalType = (typeof APPROVAL_TYPES)[number];

/**
 * A posting held for a second person's approval. Nothing reaches the ledger until it is approved: the
 * approver's action runs the posting with the request's stored input, in the same transaction that marks it
 * approved. The database refuses a decision by the person who requested or prepared it.
 */
export const approvalRequests = pgTable(
  "approval_requests",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    requestNo: text("request_no").notNull().unique(),
    documentType: text("document_type").$type<ApprovalType>().notNull(),
    /** The validated input the posting runs with (journal lines, expense, payment and allocations, void reason). */
    payload: jsonb("payload").$type<Record<string, unknown>>().notNull(),
    /** The existing record it acts on: the draft supplier invoice to post, or the document to void or reverse. */
    documentId: uuid("document_id"),
    /** Ringgit at stake: total debits, the expense or invoice total, or the payment. */
    amountMyr: money("amount_myr").notNull(),
    summary: text("summary").notNull(),
    status: text("status").$type<"pending" | "approved" | "rejected" | "cancelled">().notNull().default("pending"),
    requestedBy: uuid("requested_by")
      .notNull()
      .references(() => users.id),
    /** Who prepared the record: the creator of a draft supplier invoice, otherwise the requester. */
    preparedBy: uuid("prepared_by")
      .notNull()
      .references(() => users.id),
    requestedAt: ts("requested_at").notNull().defaultNow(),
    decidedBy: uuid("decided_by").references(() => users.id),
    decidedAt: ts("decided_at"),
    /** The approver's note, or the reason for a rejection or cancellation. */
    decisionNote: text("decision_note"),
    /** What the approval posted: the expense, journal entry or payment, and its number. */
    resultType: text("result_type"),
    resultId: uuid("result_id"),
    resultRef: text("result_ref"),
  },
  (t) => [
    index("approval_requests_status_idx").on(t.status, t.requestedAt),
    index("approval_requests_document_idx").on(t.documentId),
    index("approval_requests_result_idx").on(t.resultType, t.resultId),
    uniqueIndex("approval_requests_one_pending_uq").on(t.documentType, t.documentId).where(sql`status = 'pending' AND document_id IS NOT NULL`),
    check("approval_requests_type_check", sql`document_type IN ('manual_journal', 'journal_reversal', 'expense', 'expense_void', 'supplier_invoice', 'supplier_invoice_void', 'supplier_payment', 'supplier_payment_void')`),
    check("approval_requests_status_check", sql`status IN ('pending', 'approved', 'rejected', 'cancelled')`),
    check("approval_requests_amount_check", sql`amount_myr >= 0`),
    check("approval_requests_decision_check", sql`(status = 'pending') = (decided_at IS NULL)`),
    check("approval_requests_no_self_approval", sql`status NOT IN ('approved', 'rejected') OR (decided_by IS NOT NULL AND decided_by <> requested_by AND decided_by <> prepared_by)`),
    check("approval_requests_result_check", sql`status <> 'approved' OR result_type IS NOT NULL`),
  ],
);

/* ───────────────────────────── Partners & year-end close ───────────────────────────── */

/**
 * Partners of the LLP. Each has a capital account and a current account in the chart of accounts (created with
 * the partner). The profit-sharing ratio is in basis points (10,000 = 100%) and is applied at each year-end close;
 * the ratios used are kept with the close.
 */
export const partners = pgTable(
  "partners",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull(),
    profitShareBps: integer("profit_share_bps").notNull(),
    capitalAccountId: uuid("capital_account_id")
      .notNull()
      .references(() => accounts.id),
    currentAccountId: uuid("current_account_id")
      .notNull()
      .references(() => accounts.id),
    joinedOn: date("joined_on"),
    leftOn: date("left_on"),
    isActive: boolean("is_active").notNull().default(true),
    note: text("note"),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("partners_capital_account_uq").on(t.capitalAccountId),
    uniqueIndex("partners_current_account_uq").on(t.currentAccountId),
    check("partners_share_check", sql`${t.profitShareBps} BETWEEN 0 AND 10000`),
  ],
);

/**
 * A closed financial year: the profit allocated to the partners' current accounts by the close entry, and the
 * lock date before the close. Reopening keeps the row (with who, when and why) and reverses the entry.
 */
export const financialYearCloses = pgTable(
  "financial_year_closes",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    yearStart: date("year_start").notNull(),
    yearEnd: date("year_end").notNull(),
    /** Net profit (negative for a loss) of the year when it was closed. */
    profit: money("profit").notNull(),
    /** [{ partnerId, name, profitShareBps, amount }] */
    allocations: jsonb("allocations").$type<{ partnerId: string; name: string; profitShareBps: number; amount: string }[]>().notNull(),
    journalEntryId: uuid("journal_entry_id").references(() => journalEntries.id),
    previousLockDate: text("previous_lock_date").notNull().default(""),
    closedBy: uuid("closed_by").references(() => users.id, { onDelete: "set null" }),
    closedAt: ts("closed_at").notNull().defaultNow(),
    reopenedBy: uuid("reopened_by").references(() => users.id, { onDelete: "set null" }),
    reopenedAt: ts("reopened_at"),
    reopenReason: text("reopen_reason"),
    reversalEntryId: uuid("reversal_entry_id").references(() => journalEntries.id),
  },
  (t) => [
    uniqueIndex("financial_year_closes_open_uq").on(t.yearEnd).where(sql`${t.reopenedAt} IS NULL`),
    check("financial_year_closes_reopen_check", sql`(${t.reopenedAt} IS NULL) = (${t.reopenedBy} IS NULL AND ${t.reopenReason} IS NULL)`),
  ],
);

/**
 * Every change to a variant's unit cost (ERP weighted-average cost, or Shopify's unit cost where the ERP has
 * none), written by a database trigger on variants so no code path can skip it. Stock is valued as at a past
 * date with the cost in force then. Rows before the history began are backfilled with the cost held at the
 * variant's last update, effective from that time only.
 */
export const variantCostHistory = pgTable(
  "variant_cost_history",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    variantId: uuid("variant_id")
      .notNull()
      .references(() => variants.id, { onDelete: "cascade" }),
    effectiveAt: ts("effective_at").notNull().defaultNow(),
    avgCost: unitCost("avg_cost"),
    shopifyUnitCost: unitCost("shopify_unit_cost"),
    source: text("source").$type<"change" | "backfill">().notNull().default("change"),
  },
  (t) => [index("variant_cost_history_idx").on(t.variantId, t.effectiveAt)],
);

/* ───────────────────────────── Tax computation ───────────────────────────── */

/**
 * Income tax rates for a year of assessment, as confirmed by a person with their source (an LHDN public ruling or
 * page, or the tax agent). The ERP holds no rates of its own: a computation for a year without a rate set shows
 * chargeable income but no tax, and cannot be finalised.
 */
export const taxRateSets = pgTable("tax_rate_sets", {
  id: uuid("id").primaryKey().defaultRandom(),
  yearOfAssessment: integer("year_of_assessment").notNull().unique(),
  /** Chargeable income bands in ringgit, lowest first: [{ upTo, ratePct }], the last with upTo null. */
  bands: jsonb("bands").$type<{ upTo: number | null; ratePct: number }[]>().notNull(),
  /** Largest cost of one small value asset, and the most qualifying expenditure on them a year (null: no limit). */
  smallValueMax: money("small_value_max"),
  smallValueCap: money("small_value_cap"),
  source: text("source").notNull(),
  confirmedBy: uuid("confirmed_by").references(() => users.id, { onDelete: "set null" }),
  confirmedAt: ts("confirmed_at").notNull().defaultNow(),
});

/**
 * How an income or expense account is treated in the tax computation. Depreciation, tax expense and gains or
 * losses on disposing of fixed assets are adjusted by the computation itself; every other account with
 * activity in the year needs a treatment here before the computation can be finalised.
 */
export const accountTaxTreatments = pgTable(
  "account_tax_treatments",
  {
    accountId: uuid("account_id")
      .primaryKey()
      .references(() => accounts.id, { onDelete: "cascade" }),
    treatment: text("treatment").$type<"deductible" | "not_deductible" | "partly_deductible" | "taxable" | "not_taxable">().notNull(),
    /** For partly deductible expenses: the share that is deductible. */
    deductiblePct: numeric("deductible_pct", { precision: 5, scale: 2 }),
    note: text("note"),
    updatedBy: uuid("updated_by").references(() => users.id, { onDelete: "set null" }),
    updatedAt: updatedAt(),
  },
  (t) => [check("account_tax_treatments_pct_ck", sql`(${t.treatment} = 'partly_deductible') = (${t.deductiblePct} IS NOT NULL) AND (${t.deductiblePct} IS NULL OR (${t.deductiblePct} > 0 AND ${t.deductiblePct} < 100))`)],
);

/**
 * A tax computation for a financial year (its basis period). A draft holds the inputs (adjustments and amounts
 * brought forward) and is worked out afresh on each view; finalising stores the full result, which a database
 * trigger keeps unchanged. A final computation can only be reopened (by a Director), which keeps it on record.
 */
export const taxComputations = pgTable(
  "tax_computations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    yearEnd: date("year_end").notNull(),
    yearOfAssessment: integer("year_of_assessment").notNull(),
    status: text("status").$type<"draft" | "final" | "reopened">().notNull().default("draft"),
    inputs: jsonb("inputs").$type<TaxComputationInputs>().notNull().default({ adjustments: [] }),
    result: jsonb("result"),
    chargeableIncome: money("chargeable_income"),
    tax: money("tax"),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    finalisedBy: uuid("finalised_by").references(() => users.id, { onDelete: "set null" }),
    finalisedAt: ts("finalised_at"),
    reopenedBy: uuid("reopened_by").references(() => users.id, { onDelete: "set null" }),
    reopenedAt: ts("reopened_at"),
    reopenReason: text("reopen_reason"),
  },
  (t) => [uniqueIndex("tax_computations_current_uq").on(t.yearEnd).where(sql`${t.status} <> 'reopened'`)],
);

export type TaxAdjustment = { id: string; description: string; kind: "add" | "deduct"; stage: "business" | "total"; amount: number };
export type TaxComputationInputs = {
  adjustments: TaxAdjustment[];
  /** Only for the first computation made in the ERP; later years take these from the previous final computation. */
  lossesBf?: number | null;
  unabsorbedCaBf?: number | null;
  note?: string | null;
};

/* ───────────────────────────── Drafts ───────────────────────────── */

export type DraftKind = "expense" | "journal" | "hr_claim" | "my_claim";

/**
 * Unfinished entries saved from a form: an expense, a manual journal, or a staff claim. Kept apart from the documents
 * themselves, so a draft has no number and is never in the ledger, the reports, approvals or payroll. Posting a draft
 * runs the same checks as a new entry and deletes the draft in the same transaction.
 */
export const drafts = pgTable(
  "drafts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    kind: text("kind").$type<DraftKind>().notNull(),
    /** The form's values as typed, possibly incomplete. */
    data: jsonb("data").$type<Record<string, unknown>>().notNull(),
    createdBy: uuid("created_by")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    updatedBy: uuid("updated_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("drafts_kind_idx").on(t.kind, t.updatedAt)],
);

/* ───────────── Payment vouchers ───────────── */

/** Raw bytes (bytea), for attachments kept in the database so the nightly backup includes them. */
const bytea = customType<{ data: Buffer; driverData: Buffer }>({ dataType: () => "bytea" });

export type VoucherKind = "supplier" | "expense" | "salary" | "statutory" | "claim" | "withholding";
export type VoucherStatus = "draft" | "submitted" | "approved" | "rejected" | "cancelled" | "paid" | "void";

/**
 * Every payment out of the business. Supplier and expense payments are prepared, approved by someone else, paid at
 * the bank and only then marked paid, which is when they post. Salaries, statutory payments, claims and withholding
 * tax are approved where they arise (payroll run, claim, invoice) and get a voucher when the payment is recorded.
 */
export const paymentVouchers = pgTable(
  "payment_vouchers",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    voucherNo: text("voucher_no").notNull().unique(),
    kind: text("kind").$type<VoucherKind>().notNull(),
    status: text("status").$type<VoucherStatus>().notNull().default("draft"),
    payee: text("payee").notNull(),
    supplierId: uuid("supplier_id").references(() => suppliers.id, { onDelete: "set null" }),
    description: text("description").notNull(),
    amount: money("amount").notNull(),
    paymentMethod: text("payment_method").$type<"bank" | "cash" | "card">().notNull().default("bank"),
    bankAccountId: uuid("bank_account_id").references(() => bankAccounts.id),
    plannedDate: date("planned_date"),
    paidDate: date("paid_date"),
    bankReference: text("bank_reference"),
    /** The payee's bank details, copied when the voucher is submitted so later edits to the supplier do not change it. */
    payeeBankName: text("payee_bank_name"),
    payeeAccountName: text("payee_account_name"),
    payeeAccountNo: text("payee_account_no"),
    /** The entry that took the money out of the bank; reversing it voids the voucher. */
    journalEntryId: uuid("journal_entry_id").references(() => journalEntries.id, { onDelete: "set null" }),
    /** What is posted when it is paid: the supplier payment or expense input, without its date and reference. */
    payload: jsonb("payload").$type<Record<string, unknown>>(),
    /** The posted document: supplier_payment, expense, payroll_salary, payroll_remittance, claim_payment, withholding_remittance. */
    sourceType: text("source_type"),
    sourceId: text("source_id"),
    /** Recorded when the payment was made rather than approved beforehand (petty cash, payroll, claims, or before vouchers existed). */
    recordedDirectly: boolean("recorded_directly").notNull().default(false),
    preparedBy: uuid("prepared_by").references(() => users.id, { onDelete: "set null" }),
    submittedAt: ts("submitted_at"),
    approvedBy: uuid("approved_by").references(() => users.id, { onDelete: "set null" }),
    approvedAt: ts("approved_at"),
    approvalNote: text("approval_note"),
    rejectedBy: uuid("rejected_by").references(() => users.id, { onDelete: "set null" }),
    rejectedAt: ts("rejected_at"),
    rejectionReason: text("rejection_reason"),
    paidBy: uuid("paid_by").references(() => users.id, { onDelete: "set null" }),
    paidAt: ts("paid_at"),
    cancelledBy: uuid("cancelled_by").references(() => users.id, { onDelete: "set null" }),
    cancelledAt: ts("cancelled_at"),
    cancelReason: text("cancel_reason"),
    voidedAt: ts("voided_at"),
    voidReason: text("void_reason"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("payment_vouchers_status_idx").on(t.status),
    index("payment_vouchers_supplier_idx").on(t.supplierId),
    index("payment_vouchers_entry_idx").on(t.journalEntryId),
    uniqueIndex("payment_vouchers_source_uq").on(t.sourceType, t.sourceId),
    check("payment_vouchers_amount_ck", sql`${t.amount} > 0`),
  ],
);

export const voucherAttachments = pgTable(
  "voucher_attachments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    voucherId: uuid("voucher_id")
      .notNull()
      .references(() => paymentVouchers.id, { onDelete: "cascade" }),
    /** support: invoice, quotation or receipt behind the payment; proof: the bank's confirmation once paid. */
    purpose: text("purpose").$type<"support" | "proof">().notNull(),
    filename: text("filename").notNull(),
    contentType: text("content_type").notNull(),
    sizeBytes: integer("size_bytes").notNull(),
    data: bytea("data").notNull(),
    uploadedBy: uuid("uploaded_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [index("voucher_attachments_voucher_idx").on(t.voucherId)],
);
