import { redirect } from "next/navigation";
import { readParams, type SearchParams } from "@/lib/page";

/** Supplier payments start as payment vouchers. */
export default async function NewPaymentPage({ searchParams }: { searchParams: SearchParams }) {
  const params = await readParams(searchParams);
  const qs = new URLSearchParams({ kind: "supplier", ...(params.supplier ? { supplier: params.supplier } : {}), ...(params.invoice ? { invoice: params.invoice } : {}) });
  redirect(`/accounting/vouchers/new?${qs}`);
}
