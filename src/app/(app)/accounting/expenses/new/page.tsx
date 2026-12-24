import Link from "next/link";
import { sql } from "drizzle-orm";
import { EntityForm } from "@/components/forms/entity-form";
import { Card, CardBody, CardHeader, Notice } from "@/components/ui";
import { requireUser } from "@/lib/auth/session";
import { db } from "@/lib/db";
import { localDate } from "@/lib/dates";
import { bankAccountOptions, expenseCategoryOptions } from "@/lib/services/accounting-queries";
import { supplierOptions } from "@/lib/services/purchasing-queries";
import { getDraft } from "@/lib/services/drafts";
import { readParams, type SearchParams } from "@/lib/page";

export const metadata = { title: "Record expense" };

export default async function NewExpensePage({ searchParams }: { searchParams: SearchParams }) {
  const user = await requireUser("accounting.manage");
  const params = await readParams(searchParams);
  const draft = params.draft ? await getDraft(user, "expense", params.draft) : null;
  const [categories, banks, suppliers, campaigns] = await Promise.all([
    expenseCategoryOptions(),
    bankAccountOptions(),
    supplierOptions(),
    db()
      .execute(sql`SELECT id, code, name FROM campaigns WHERE status IN ('planned', 'active', 'completed') ORDER BY start_date DESC LIMIT 200`)
      .then((r) => (r.rows as { id: string; code: string; name: string }[]).map((c) => ({ value: c.id, label: `${c.name} (${c.code})` }))),
  ]);
  return (
    <div className="space-y-6">
      <Link href="/accounting/expenses" className="text-[12.5px] text-mist hover:text-ink">
        ← Expenses
      </Link>
      <Notice title="What to record here">
        Running costs paid outside purchasing and payroll: ads, subscriptions, rent, courier bills, packaging, professional fees. Link marketing spend to its campaign so ROAS and CPA use it. Stock bought from suppliers goes through Purchasing.
      </Notice>
      {params.draft && !draft && <Notice tone="caution" title="Draft not found">It may have been posted or deleted. Check the expenses list before entering it again.</Notice>}
      <Card>
        <CardHeader title={draft ? "Continue expense draft" : "Record an expense"} description="Posts immediately: Dr the category's account, Cr the bank, cash or accrued expenses (unpaid, no supplier). An unpaid bill from a supplier is recorded as a supplier invoice, so it appears in payables and is settled under Purchasing → Payments." />
        <CardBody>
          <EntityForm
            url="/api/accounting/expenses"
            redirectTemplate="/accounting/expenses"
            submitLabel="Record and post"
            initial={draft ? draft.data : { expenseDate: localDate(), paymentMethod: "bank", bankAccountId: banks.length === 1 ? banks[0].value : "" }}
            draft={{ url: "/api/accounting/expenses/drafts", id: draft?.id, redirect: "/accounting/expenses" }}
            fields={[
              { name: "expenseDate", label: "Date", type: "date", required: true },
              { name: "categoryId", label: "Category", type: "select", required: true, options: categories.map((c) => ({ value: c.value, label: `${c.label}${c.isMarketing ? " · marketing" : ""}` })) },
              { name: "description", label: "Description", required: true, span: 2, placeholder: "e.g. Meta ads, March; Shopify plan" },
              { name: "payee", label: "Payee", placeholder: "Who was paid" },
              { name: "reference", label: "Reference", placeholder: "Invoice or receipt no.", hint: "Required for an unpaid bill from a supplier: the supplier's invoice number" },
              { name: "amount", label: "Amount excluding tax (RM)", type: "money", required: true },
              { name: "taxAmount", label: "Tax charged (RM)", type: "money", hint: "SST or service tax on the bill; posted with the expense because it is not recoverable" },
              {
                name: "paymentMethod",
                label: "Paid by",
                type: "select",
                required: true,
                options: [
                  { value: "bank", label: "Bank transfer" },
                  { value: "card", label: "Card (choose the account it is paid from)" },
                  { value: "cash", label: "Cash" },
                  { value: "unpaid", label: "Not yet paid" },
                ],
              },
              { name: "bankAccountId", label: "Bank account", type: "select", options: banks, hint: "Required for bank and card payments" },
              { name: "supplierId", label: "Supplier", type: "select", options: suppliers.map((s) => ({ value: s.value, label: s.label })), hint: "Optional; an unpaid bill with a supplier becomes a supplier invoice in accounts payable" },
              { name: "campaignId", label: "Campaign", type: "select", options: campaigns, hint: "Optional; counts the spend in that campaign's ROAS and CPA" },
            ]}
          />
        </CardBody>
      </Card>
    </div>
  );
}
