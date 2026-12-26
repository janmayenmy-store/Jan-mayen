import Link from "next/link";
import { notFound } from "next/navigation";
import { Card, CardBody, CardHeader, Notice } from "@/components/ui";
import { requireUser } from "@/lib/auth/session";
import { getVoucher } from "@/lib/services/vouchers";
import { ExpenseVoucherForm, SupplierVoucherForm } from "../../forms";
import type { SupplierVoucherValues } from "../../../../purchasing/payments/new/payment-form";

export const metadata = { title: "Edit payment voucher" };

export default async function EditVoucherPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireUser("accounting.manage");
  const { id } = await params;
  const data = await getVoucher(id);
  if (!data) notFound();
  const { v } = data;
  const back = (
    <Link href={`/accounting/vouchers/${v.id}`} className="text-[12.5px] text-mist hover:text-ink">
      ← {v.voucherNo}
    </Link>
  );
  if (!(v.status === "draft" || v.status === "rejected") || v.preparedBy !== user.id || (v.kind !== "supplier" && v.kind !== "expense")) {
    return (
      <div className="space-y-6">
        {back}
        <Notice tone="caution" title="This voucher cannot be changed">
          Only the preparer can change a draft or rejected voucher.
        </Notice>
      </div>
    );
  }
  const p = (v.payload ?? {}) as Record<string, unknown>;
  return (
    <div className="space-y-6">
      {back}
      <Card>
        <CardHeader title={`Edit ${v.voucherNo}`} description={v.status === "rejected" ? "Saving returns it to draft; submit it again for approval." : undefined} />
        <CardBody>
          {v.kind === "supplier" ? (
            <SupplierVoucherForm voucherId={v.id} initial={{ ...(p as unknown as SupplierVoucherValues), plannedDate: v.plannedDate ?? "" }} />
          ) : (
            <ExpenseVoucherForm voucherId={v.id} initial={{ ...p, payee: v.payee, plannedDate: v.plannedDate, payeeBankName: v.payeeBankName, payeeAccountName: v.payeeAccountName, payeeAccountNo: v.payeeAccountNo }} />
          )}
        </CardBody>
      </Card>
    </div>
  );
}
