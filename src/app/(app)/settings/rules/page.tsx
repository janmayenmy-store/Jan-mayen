import { EntityForm, type FieldDef } from "@/components/forms/entity-form";
import { Card, CardBody, CardHeader, DefinitionList, Notice } from "@/components/ui";
import { requireUser } from "@/lib/auth/session";
import { can, ROLES } from "@/lib/auth/rbac";
import { getSettings, type SettingsKey } from "@/lib/settings";

export const metadata = { title: "Business rules" };

const GROUPS: { key: SettingsKey; title: string; description: string; fields: FieldDef[] }[] = [
  {
    key: "accounting",
    title: "Accounting",
    description: "The lock date stops any ledger entry dated on or before it (enforced by the database). Only a Finance Manager, a Director or the Super Administrator can move it.",
    fields: [
      { name: "lockDate", label: "Books locked up to and including", type: "date" },
      { name: "financialYearStartMonth", label: "Financial year starts in month (1–12)", type: "number", min: 1, max: 12 },
      { name: "autoPostShopify", label: "Post Shopify orders and refunds to the ledger automatically", type: "checkbox" },
      { name: "sstRegistered", label: "SST-registered (tax collected is payable to RMCD)", type: "checkbox" },
      {
        name: "sstRegisteredFor",
        label: "Registered for",
        type: "select",
        options: [
          { value: "sales_tax", label: "Sales tax" },
          { value: "service_tax", label: "Service tax" },
          { value: "both", label: "Sales tax and service tax (two returns)" },
        ],
      },
      { name: "sstRegisteredFrom", label: "SST registration effective from", type: "date", hint: "Starts the first taxable period. Later periods are two months, ending in the same odd or even month as the financial year." },
    ],
  },
  {
    key: "approvals",
    title: "Approvals",
    description:
      "Postings at or above a threshold wait for a second person before they reach the ledger. Supplier and expense payments go through payment vouchers: prepared with their documents, approved by someone else, paid at the bank, then marked paid, which is when they post. The person who raised or prepared a document can never approve it. Finance Managers approve up to their limit; Directors and the Super Administrator have no limit. A threshold of 0 holds every posting of that type. With only one person able to approve, switch a type off rather than leave postings waiting.",
    fields: [
      { name: "journalsRequireApproval", label: "Manual journals need approval", type: "checkbox" },
      { name: "journalThreshold", label: "Journals from (RM, total debits)", type: "money", min: 0 },
      { name: "expensesRequireApproval", label: "Expenses need approval", type: "checkbox" },
      { name: "expenseThreshold", label: "Expenses from (RM, incl. tax)", type: "money", min: 0 },
      { name: "supplierInvoicesRequireApproval", label: "Supplier invoices need approval to post", type: "checkbox" },
      { name: "supplierInvoiceThreshold", label: "Supplier invoices from (RM)", type: "money", min: 0 },
      { name: "paymentsRequireApproval", label: "Payment vouchers need a second person's approval", type: "checkbox" },
      { name: "paymentThreshold", label: "Payment vouchers from (RM)", type: "money", min: 0 },
      { name: "pettyCashLimit", label: "Petty-cash limit (RM): paid expenses from this amount need a payment voucher", type: "money", min: 0 },
      { name: "voucherDocumentRequired", label: "A supporting document is required before a voucher is submitted", type: "checkbox" },
      { name: "voucherApproverTwoFactor", label: "Approvers must have two-factor sign-in on to approve payment vouchers", type: "checkbox" },
      { name: "voucherPayerRoles", label: "Roles, besides approvers, who may mark approved vouchers paid (never their own)", type: "multiselect", span: 2, options: ROLES.map((r) => ({ value: r.id, label: r.label })) },
      { name: "voidsRequireApproval", label: "Voids and reversals follow the same rules", type: "checkbox" },
      { name: "financeManagerLimit", label: "Finance Manager approval limit (RM)", type: "money", min: 0 },
    ],
  },
  {
    key: "security",
    title: "Sign-in security",
    description:
      "People in these roles must set up two-factor sign-in (a code from an authenticator app after the password) before they can use the ERP. Anyone else can turn it on for themselves from their account page. If someone loses their phone and recovery codes, the Super Administrator can reset it from Users & roles.",
    fields: [{ name: "twoFactorRequiredRoles", label: "Two-factor sign-in required for", type: "multiselect", span: 2, options: ROLES.map((r) => ({ value: r.id, label: r.label })) }],
  },
  {
    key: "inventory",
    title: "Inventory",
    description:
      "Mirror mode keeps Shopify as the source of truth for stock at Shopify locations: the ERP records costs but does not change Shopify quantities. Push mode sends ERP stock changes at Shopify locations to Shopify as adjustments, checked against the quantity Shopify reports.",
    fields: [
      { name: "shopifyStockMode", label: "Shopify stock mode", type: "select", required: true, options: [{ value: "mirror", label: "Mirror (read only)" }, { value: "push", label: "Push ERP changes to Shopify" }] },
      { name: "defaultReorderPoint", label: "Default reorder point (units)", type: "number", min: 0 },
      { name: "defaultReorderQty", label: "Default reorder quantity (units)", type: "number", min: 0 },
      { name: "defaultLeadTimeDays", label: "Default supplier lead time (days)", type: "number", min: 0 },
      { name: "deadStockDays", label: "Dead stock after no sale for (days)", type: "number", min: 1 },
      { name: "slowMovingSellThrough", label: "Slow mover below sell-through of", type: "number", step: "0.01", min: 0, max: 1, hint: "0–1; 0.2 = 20%" },
      { name: "agingBucketsDays", label: "Stock ageing buckets (days)", type: "tags", hint: "e.g. 30, 60, 90, 180" },
    ],
  },
  {
    key: "crm",
    title: "Customer segments",
    description: "Segments are recalculated nightly and after each manual sync. Percentile rules apply only once there are at least 20 purchasing customers.",
    fields: [
      { name: "newCustomerDays", label: "New: first order within (days)", type: "number", min: 1 },
      { name: "atRiskDays", label: "At-risk: no order for (days)", type: "number", min: 1 },
      { name: "inactiveDays", label: "Inactive: no order for (days)", type: "number", min: 1 },
      { name: "vipMinSpend", label: "VIP: lifetime net spend at least (RM)", type: "money", min: 0 },
      { name: "vipTopPercent", label: "VIP: or top share of customers by spend", type: "number", step: "0.01", min: 0, max: 1, hint: "0.05 = top 5%" },
      { name: "highValueTopPercent", label: "High-value: top share by spend", type: "number", step: "0.01", min: 0, max: 1, hint: "0.2 = top 20%" },
      { name: "expectedLifespanYears", label: "CLV: expected customer lifespan (years)", type: "number", step: "0.5", min: 0.5 },
    ],
  },
  {
    key: "sync",
    title: "Sync schedule",
    description: "How often the worker runs incremental syncs. Shopify webhooks update records in between. Buffer's API allows about 600 requests a day.",
    fields: [
      { name: "shopifyIntervalMinutes", label: "Shopify every (minutes)", type: "number", min: 5 },
      { name: "bufferIntervalMinutes", label: "Buffer every (minutes)", type: "number", min: 60 },
      { name: "notifyNewOrders", label: "Notify on new orders", type: "checkbox" },
    ],
  },
  {
    key: "reports",
    title: "Automated reports",
    description: "Daily (07:00), weekly (Monday 07:30) and monthly (1st, 08:00) reports are generated by the worker and emailed as PDF and Excel when SMTP is configured.",
    fields: [
      { name: "recipients", label: "Email recipients", type: "tags", span: 2, hint: "Comma-separated email addresses" },
      { name: "dailyEnabled", label: "Daily report", type: "checkbox" },
      { name: "weeklyEnabled", label: "Weekly report", type: "checkbox" },
      { name: "monthlyEnabled", label: "Monthly report", type: "checkbox" },
    ],
  },
  {
    key: "assistant",
    title: "AI Business Assistant",
    description: "Higher effort gives more thorough answers but takes longer and costs more per question.",
    fields: [
      { name: "enabled", label: "Assistant enabled", type: "checkbox" },
      { name: "model", label: "Model", required: true },
      { name: "effort", label: "Effort", type: "select", required: true, options: [{ value: "low", label: "Low" }, { value: "medium", label: "Medium" }, { value: "high", label: "High" }] },
    ],
  },
];

export default async function RulesPage() {
  const user = await requireUser("settings.view");
  const manage = can(user.role, "settings.manage");
  const values = Object.fromEntries(await Promise.all(GROUPS.map(async (g) => [g.key, await getSettings(g.key)] as const))) as Record<string, Record<string, unknown>>;
  return (
    <div className="space-y-5">
      {!manage && <Notice tone="info">You can view these rules. Only the Super Administrator can change them{can(user.role, "accounting.lock") ? ", except the accounting lock date, which you can change" : ""}.</Notice>}
      {GROUPS.map((g) => {
        const editable = manage || (g.key === "accounting" && can(user.role, "accounting.lock"));
        const fields = manage ? g.fields : g.key === "accounting" && editable ? g.fields.filter((f) => f.name === "lockDate") : [];
        return (
          <Card key={g.key} id={g.key}>
            <CardHeader title={g.title} description={g.description} />
            <CardBody>
              {fields.length ? (
                <EntityForm url={`/api/settings/${g.key}`} method="PUT" fields={fields} initial={values[g.key]} />
              ) : (
                <DefinitionList
                  items={g.fields.map((f) => {
                    const v = values[g.key][f.name];
                    return { label: f.label, value: typeof v === "boolean" ? (v ? "Yes" : "No") : Array.isArray(v) ? v.join(", ") || "—" : String(v ?? "") || "—" };
                  })}
                />
              )}
            </CardBody>
          </Card>
        );
      })}
    </div>
  );
}
