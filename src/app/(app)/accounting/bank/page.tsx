import Link from "next/link";
import { EntityForm } from "@/components/forms/entity-form";
import { Badge, Card, CardBody, CardHeader, EmptyState, Table } from "@/components/ui";
import { requireUser } from "@/lib/auth/session";
import { can } from "@/lib/auth/rbac";
import { formatDate } from "@/lib/dates";
import { formatMYR } from "@/lib/money";
import { listBankAccounts } from "@/lib/services/accounting-queries";
import { unlinkedBankGlAccounts } from "@/lib/services/accounting-setup";

export const metadata = { title: "Bank accounts" };

export default async function BankAccountsPage() {
  const user = await requireUser("accounting.view");
  const [banks, unlinked] = await Promise.all([listBankAccounts(), unlinkedBankGlAccounts()]);
  const manage = can(user.role, "accounting.manage");
  return (
    <div className="space-y-6">
      <Card>
        <CardHeader title="Bank accounts" description="Import each account's statement and match its lines to the ledger. A reconciled account confirms the cash figures in every report." />
        <CardBody className="p-0">
          {banks.length === 0 ? (
            <EmptyState title="No bank accounts" description="Add the business current account below, then import its statement." />
          ) : (
            <Table>
              <thead>
                <tr>
                  <th>Account</th>
                  <th className="r">Ledger balance</th>
                  <th className="r">Statement balance</th>
                  <th>Last statement line</th>
                  <th className="r">Unreconciled lines</th>
                </tr>
              </thead>
              <tbody>
                {banks.map((b) => (
                  <tr key={b.id} className={b.isActive ? undefined : "opacity-60"}>
                    <td className="min-w-[220px]">
                      <Link href={`/accounting/bank/${b.id}`} className="font-semibold hover:underline">
                        {b.name}
                      </Link>
                      {!b.isActive && <Badge tone="neutral" className="ml-2">Inactive</Badge>}
                      <div className="text-[11.5px] text-mist">
                        {b.code} {b.accountName}
                        {b.bankName ? ` · ${b.bankName}` : ""}
                        {b.accountNoMasked ? ` · ${b.accountNoMasked}` : ""}
                      </div>
                    </td>
                    <td className="r num font-semibold">{formatMYR(b.ledgerBalance)}</td>
                    <td className="r num">{b.statementBalance === null ? <span className="text-mist">—</span> : formatMYR(b.statementBalance)}</td>
                    <td className="whitespace-nowrap">{b.lastStatementDate ? formatDate(b.lastStatementDate) : <span className="text-mist">No statement imported</span>}</td>
                    <td className="r">{b.unmatched ? <Badge tone="caution">{b.unmatched}</Badge> : <span className="text-mist">—</span>}</td>
                  </tr>
                ))}
              </tbody>
            </Table>
          )}
        </CardBody>
      </Card>

      {manage && (
        <Card>
          <CardHeader title="Add a bank account" description="Each bank account has its own ledger account (10xx). Store only the last digits of the account number." />
          <CardBody>
            <EntityForm
              url="/api/accounting/bank-accounts"
              submitLabel="Add bank account"
              initial={{ accountCode: unlinked[0]?.code ?? "new" }}
              fields={[
                { name: "name", label: "Name", required: true, placeholder: "e.g. Maybank current account" },
                { name: "bankName", label: "Bank", placeholder: "e.g. Maybank" },
                { name: "accountNoMasked", label: "Account number (last digits)", placeholder: "****1234" },
                {
                  name: "accountCode",
                  label: "Ledger account",
                  type: "select",
                  required: true,
                  options: [...unlinked.map((a) => ({ value: a.code, label: `${a.code} ${a.name}` })), { value: "new", label: "Create a new 10xx bank account" }],
                },
              ]}
            />
          </CardBody>
        </Card>
      )}
    </div>
  );
}
