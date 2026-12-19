import Link from "next/link";
import { EntityForm } from "@/components/forms/entity-form";
import { Badge, Card, CardBody, CardHeader, DefinitionList, Notice, Table } from "@/components/ui";
import { requireUser } from "@/lib/auth/session";
import { can } from "@/lib/auth/rbac";
import { formatDate, localDate } from "@/lib/dates";
import { formatMYR, formatNumber } from "@/lib/money";
import { openingInventoryPreview } from "@/lib/services/accounting";
import { ACCOUNT_TYPES, chartOfAccounts } from "@/lib/services/accounting-queries";
import { SUBTYPES } from "@/lib/services/accounting-setup";

export const metadata = { title: "Chart of accounts" };

const TYPE_LABEL: Record<string, string> = { asset: "Assets", liability: "Liabilities", equity: "Equity", income: "Income", expense: "Expenses" };
const subtypeLabel = (type: string, subtype: string) => SUBTYPES[type]?.find((s) => s.value === subtype)?.label ?? subtype;

export default async function ChartOfAccountsPage() {
  const user = await requireUser("accounting.view");
  const today = localDate();
  const [accounts, opening] = await Promise.all([chartOfAccounts(today), openingInventoryPreview()]);
  const manage = can(user.role, "accounting.manage");

  return (
    <div className="space-y-6">
      <Notice title="Balances as at today, on each account's natural side">
        Assets and expenses show debit balances; liabilities, equity and income show credit balances. System accounts are used by automatic postings: rename them freely, but their codes and statement groups are fixed.
      </Notice>

      {ACCOUNT_TYPES.map((type) => {
        const list = accounts.filter((a) => a.type === type);
        return (
          <Card key={type}>
            <CardHeader title={TYPE_LABEL[type]} description={`${list.length} account${list.length === 1 ? "" : "s"}`} />
            <CardBody className="p-0">
              <Table>
                <thead>
                  <tr>
                    <th>Account</th>
                    <th>Statement group</th>
                    <th className="r">Entries</th>
                    <th className="r">Balance</th>
                  </tr>
                </thead>
                <tbody>
                  {list.map((a) => (
                    <tr key={a.id} className={a.isActive ? undefined : "opacity-60"}>
                      <td className="min-w-[260px]">
                        <Link href={`/accounting/journal?account=${a.code}&period=custom&from=2000-01-01&to=${today}`} className="hover:underline">
                          <span className="num font-semibold">{a.code}</span> {a.name}
                        </Link>
                        <span className="ml-2 inline-flex gap-1.5 align-middle">
                          {a.isSystem && <Badge tone="info">System</Badge>}
                          {!a.isActive && <Badge tone="neutral">Inactive</Badge>}
                        </span>
                        {a.description && <div className="text-[11.5px] text-mist">{a.description}</div>}
                        {manage && (
                          <details className="mt-1">
                            <summary className="cursor-pointer text-[12px] font-semibold text-graphite hover:text-ink">Edit</summary>
                            <div className="mt-2 max-w-xl rounded-[var(--radius-lg)] bg-paper p-4">
                              <EntityForm
                                url={`/api/accounting/accounts/${a.id}`}
                                method="PATCH"
                                submitLabel="Save"
                                initial={{ name: a.name, description: a.description ?? "", subtype: a.subtype, isActive: a.isActive }}
                                fields={[
                                  { name: "name", label: "Name", required: true },
                                  ...(a.isSystem ? [] : [{ name: "subtype", label: "Statement group", type: "select" as const, required: true, options: SUBTYPES[a.type] }]),
                                  { name: "description", label: "Description", type: "textarea", span: 2 },
                                  ...(a.isSystem ? [] : [{ name: "isActive", label: "Active (deactivating needs a zero balance)", type: "checkbox" as const }]),
                                ]}
                              />
                            </div>
                          </details>
                        )}
                      </td>
                      <td className="text-graphite">
                        {subtypeLabel(a.type, a.subtype)}
                        {a.cashFlowCategory !== "operating" && <div className="text-[11.5px] text-mist">Cash flow: {a.cashFlowCategory}</div>}
                      </td>
                      <td className="r num text-graphite">{a.lines ? formatNumber(a.lines) : "—"}</td>
                      <td className={a.balance < 0 ? "r num text-negative" : "r num"}>{a.lines ? formatMYR(a.balance) : <span className="text-mist">—</span>}</td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            </CardBody>
          </Card>
        );
      })}

      <div className="grid gap-6 xl:grid-cols-2">
        {manage && (
          <Card>
            <CardHeader title="Add an account" description="Use the code range of its type: assets 1000s, liabilities 2000s, equity 3000s, income 4000s, expenses 5000–7999." />
            <CardBody>
              <EntityForm
                url="/api/accounting/accounts"
                submitLabel="Add account"
                initial={{ group: "expense:opex" }}
                fields={[
                  { name: "code", label: "Code", required: true, placeholder: "e.g. 6720" },
                  { name: "name", label: "Name", required: true, placeholder: "e.g. Photography studio hire" },
                  {
                    name: "group",
                    label: "Type and statement group",
                    type: "select",
                    required: true,
                    span: 2,
                    options: ACCOUNT_TYPES.flatMap((t) => SUBTYPES[t].map((s) => ({ value: `${t}:${s.value}`, label: `${TYPE_LABEL[t]} · ${s.label}` }))),
                  },
                  { name: "description", label: "Description", type: "textarea", span: 2 },
                ]}
              />
            </CardBody>
          </Card>
        )}

        <Card>
          <div id="opening" className="scroll-mt-24" />
          <CardHeader title="Opening inventory" description="Stock that existed before the ERP (imported from Shopify as opening quantities), valued at the unit cost recorded in Shopify or on the variant." />
          <CardBody>
            <DefinitionList
              items={[
                { label: "Costed opening units", value: formatNumber(opening.units) },
                { label: "Value at cost", value: formatMYR(opening.value) },
                {
                  label: "Units without a cost",
                  value: opening.unitsWithoutCost ? <span className="text-caution">{formatNumber(opening.unitsWithoutCost)} (not valued; add costs in Shopify, then resync)</span> : "None",
                },
                {
                  label: "Posted",
                  value: opening.posted ? (
                    <Link href={`/accounting/journal/${opening.posted.id}`} className="hover:underline">
                      {opening.posted.entryNo} on {formatDate(opening.posted.date)}
                    </Link>
                  ) : (
                    "Not yet"
                  ),
                },
              ]}
            />
            {manage && !opening.posted && opening.value > 0 && (
              <div className="mt-5 border-t border-line pt-5">
                <p className="mb-3 text-[12.5px] text-graphite">
                  Posts once: Dr 1200 Inventory / Cr 3900 Opening balance equity. Date it on or before the first day the ERP records trading, so later sales take cost from it. Agree the value with your accountant first.
                </p>
                <EntityForm url="/api/accounting/opening-inventory" submitLabel="Post opening inventory" columns={1} initial={{ date: today }} fields={[{ name: "date", label: "Posting date", type: "date", required: true }]} />
              </div>
            )}
          </CardBody>
        </Card>
      </div>
    </div>
  );
}
