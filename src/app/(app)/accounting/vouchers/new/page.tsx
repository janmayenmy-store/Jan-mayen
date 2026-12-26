import Link from "next/link";
import { Card, CardBody, CardHeader, Notice } from "@/components/ui";
import { requireUser } from "@/lib/auth/session";
import { cn } from "@/lib/cn";
import { readParams, type SearchParams } from "@/lib/page";
import { getSettings } from "@/lib/settings";
import { ExpenseVoucherForm, SupplierVoucherForm } from "../forms";

export const metadata = { title: "New payment voucher" };

export default async function NewVoucherPage({ searchParams }: { searchParams: SearchParams }) {
  await requireUser("accounting.manage");
  const params = await readParams(searchParams);
  const kind = params.kind === "expense" ? "expense" : "supplier";
  const rules = await getSettings("approvals");
  const tab = (k: string, label: string) => (
    <Link href={`/accounting/vouchers/new?kind=${k}`} className={cn("rounded-full px-3.5 py-1.5 text-[13px]", kind === k ? "bg-ink font-semibold text-white" : "bg-paper text-graphite hover:text-ink")}>
      {label}
    </Link>
  );
  return (
    <div className="space-y-6">
      <Link href="/accounting/vouchers" className="text-[12.5px] text-mist hover:text-ink">
        ← Payment vouchers
      </Link>
      <div className="flex flex-wrap gap-2">
        {tab("supplier", "Pay a supplier's invoices")}
        {tab("expense", "Pay an expense or bill")}
      </div>
      <Notice title="How a payment voucher works">
        1. Save it as a draft and attach the supporting documents{rules.voucherDocumentRequired ? " (at least one is required)" : ""}. 2. Submit it: someone else approves it within their limit. 3. Pay at the bank. 4. Mark it paid with the bank&apos;s reference: only then is it posted to the accounts.
        Salaries, statutory payments, staff claims and withholding tax are paid from their own pages and get a voucher automatically.
      </Notice>
      <Card>
        <CardHeader
          title={kind === "supplier" ? "Supplier payment voucher" : "Expense payment voucher"}
          description={
            kind === "supplier"
              ? "For posted supplier invoices (or an advance). When paid it posts Dr 2000 Accounts payable, Cr the bank, and marks the invoices paid."
              : `For a bill paid straight away rather than recorded as a supplier invoice. When paid it posts Dr the category's account, Cr the bank or cash. Expenses under RM ${rules.pettyCashLimit.toFixed(2)} may be recorded directly under Expenses as petty cash.`
          }
        />
        <CardBody>{kind === "supplier" ? <SupplierVoucherForm supplier={params.supplier} invoice={params.invoice} /> : <ExpenseVoucherForm />}</CardBody>
      </Card>
    </div>
  );
}
