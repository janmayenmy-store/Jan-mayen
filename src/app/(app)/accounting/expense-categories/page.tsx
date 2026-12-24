import Link from "next/link";
import { EntityForm } from "@/components/forms/entity-form";
import { Badge, Card, CardBody, CardHeader, EmptyState, Notice, Table } from "@/components/ui";
import { requireUser } from "@/lib/auth/session";
import { can } from "@/lib/auth/rbac";
import { formatNumber } from "@/lib/money";
import { listExpenseCategories } from "@/lib/services/expense-categories";

export const metadata = { title: "Expense categories" };

export default async function ExpenseCategoriesPage() {
  const user = await requireUser("accounting.view");
  const manage = can(user.role, "accounting.manage");
  const categories = await listExpenseCategories();

  const groups: { key: string; title: string; items: typeof categories }[] = [];
  for (const c of categories) {
    const key = c.group.label;
    let g = groups.find((x) => x.key === key);
    if (!g) {
      g = { key, title: c.group.code ? `${c.group.code} – ${c.group.label}` : c.group.label, items: [] };
      groups.push(g);
    }
    g.items.push(c);
  }
  const active = categories.filter((c) => c.isActive).length;

  return (
    <div className="space-y-6">
      <Notice title="What people choose from when they record an expense or a staff claim">
        Each category posts to one account in the chart of accounts. To use a new code, add it here: if the code is not in the chart yet, the account is created with it. Deactivate a category you no longer use; past expenses keep it. Marketing spend (ROAS, CPA and the P&amp;L&apos;s marketing line) follows the account&apos;s statement group.
      </Notice>

      {manage && (
        <Card>
          <CardHeader title="Add a category" description="Codes 5000–5999 are cost of sales; 6000–6999 are operating expenses. Use the heading's range, e.g. 6260 for a new Office and IT cost." />
          <CardBody>
            <EntityForm
              url="/api/accounting/expense-categories"
              submitLabel="Add category"
              initial={{ isMarketing: false }}
              fields={[
                { name: "code", label: "Account code", required: true, placeholder: "e.g. 6260", hint: "An existing expense account, or a new code" },
                { name: "name", label: "Name", required: true, placeholder: "e.g. Printer ink and toner" },
                { name: "isMarketing", label: "Marketing spend (counts in ROAS and CPA)", type: "checkbox", span: 2, hint: "For a new code only. An existing account keeps its statement group." },
              ]}
            />
          </CardBody>
        </Card>
      )}

      {categories.length === 0 ? (
        <Card>
          <CardBody>
            <EmptyState title="No expense categories yet" description="Run the reference-data seed (npm run db:seed) to load the standard list, or add one above." />
          </CardBody>
        </Card>
      ) : (
        groups.map((g) => (
          <Card key={g.key}>
            <CardHeader title={g.title} description={`${g.items.length} categor${g.items.length === 1 ? "y" : "ies"}`} />
            <CardBody className="p-0">
              <Table>
                <thead>
                  <tr>
                    <th>Category</th>
                    <th>Posts to</th>
                    <th className="r">Expenses and claims</th>
                  </tr>
                </thead>
                <tbody>
                  {g.items.map((c) => (
                    <tr key={c.id} className={c.isActive ? undefined : "opacity-60"}>
                      <td className="min-w-[280px]">
                        <span className="num font-semibold">{c.code}</span> {c.name}
                        <span className="ml-2 inline-flex gap-1.5 align-middle">
                          {c.isMarketing && <Badge tone="info">Marketing</Badge>}
                          {!c.isActive && <Badge tone="neutral">Inactive</Badge>}
                          {c.isActive && !c.accountActive && <Badge tone="caution">Account inactive</Badge>}
                        </span>
                        {manage && (
                          <details className="mt-1">
                            <summary className="cursor-pointer text-[12px] font-semibold text-graphite hover:text-ink">Edit</summary>
                            <div className="mt-2 max-w-xl rounded-[var(--radius-lg)] bg-paper p-4">
                              <EntityForm
                                url={`/api/accounting/expense-categories/${c.id}`}
                                method="PATCH"
                                submitLabel="Save"
                                initial={{ name: c.name, isActive: c.isActive }}
                                fields={[
                                  { name: "name", label: "Name", required: true, span: 2 },
                                  { name: "isActive", label: "Active (shown on the expense and claim forms)", type: "checkbox", span: 2 },
                                ]}
                              />
                            </div>
                          </details>
                        )}
                      </td>
                      <td className="text-graphite">
                        <Link href="/accounting/accounts" className="hover:underline">
                          <span className="num">{c.code}</span> {c.accountName}
                        </Link>
                        {c.isCostOfSales && <div className="text-[11.5px] text-mist">Cost of sales</div>}
                      </td>
                      <td className="r num">{c.uses ? formatNumber(c.uses) : <span className="text-mist">—</span>}</td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            </CardBody>
          </Card>
        ))
      )}

      <p className="text-[12px] text-mist">
        {active} active of {categories.length}. Rename or deactivate the accounts themselves under{" "}
        <Link href="/accounting/accounts" className="font-semibold hover:underline">
          Chart of accounts
        </Link>
        .
      </p>
    </div>
  );
}
