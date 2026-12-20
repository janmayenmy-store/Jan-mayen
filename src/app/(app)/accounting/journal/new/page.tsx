import Link from "next/link";
import { JournalForm } from "@/components/accounting/journal-form";
import { Card, CardBody, CardHeader, Notice } from "@/components/ui";
import { requireUser } from "@/lib/auth/session";
import { db } from "@/lib/db";
import { localDate } from "@/lib/dates";
import { accountOptions } from "@/lib/services/accounting-queries";
import { supplierOptions } from "@/lib/services/purchasing-queries";
import { lockDate } from "@/lib/services/ledger";

export const metadata = { title: "Manual journal" };

export default async function NewJournalPage() {
  await requireUser("accounting.manage");
  const [accounts, suppliers, lock] = await Promise.all([accountOptions(), supplierOptions(false), lockDate(db())]);
  // Inventory and GRNI change only through stock and purchasing documents, so they are not offered here.
  const journalAccounts = accounts.filter((a) => a.value !== "1200" && a.value !== "2100");
  return (
    <div className="space-y-6">
      <Link href="/accounting/journal" className="text-[12.5px] text-mist hover:text-ink">
        ← Journal
      </Link>
      <Notice title="Use manual journals for what the ERP does not post itself">
        Capital introduced, loans, depreciation, accruals, opening balances and your accountant&apos;s adjustments. Sales, purchases, stock, payroll and expenses post automatically from their own screens; journal them here only if they happened outside the ERP, or they will be counted twice. Inventory and goods received not invoiced cannot be journalled; a payables or receivables line must name the supplier or customer and give a reason.
      </Notice>
      <Card>
        <CardHeader title="New manual journal" description="Debits must equal credits. Once posted, a journal is corrected by reversing it, never by editing." />
        <CardBody>
          <JournalForm
            accounts={journalAccounts.map((a) => ({ value: a.value, label: a.label }))}
            suppliers={suppliers.map((s) => ({ value: s.value, label: s.label }))}
            today={localDate()}
            lockDate={lock}
          />
        </CardBody>
      </Card>
    </div>
  );
}
