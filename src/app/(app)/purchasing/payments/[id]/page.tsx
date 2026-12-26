import { and, eq } from "drizzle-orm";
import { notFound, redirect } from "next/navigation";
import { z } from "zod";
import { requireUser } from "@/lib/auth/session";
import { db, schema } from "@/lib/db";

/** A supplier payment is shown on its payment voucher. */
export default async function PaymentPage({ params }: { params: Promise<{ id: string }> }) {
  await requireUser("accounting.view");
  const { id } = await params;
  if (!z.string().uuid().safeParse(id).success) notFound();
  const [v] = await db()
    .select({ id: schema.paymentVouchers.id })
    .from(schema.paymentVouchers)
    .where(and(eq(schema.paymentVouchers.sourceType, "supplier_payment"), eq(schema.paymentVouchers.sourceId, id)))
    .limit(1);
  if (!v) notFound();
  redirect(`/accounting/vouchers/${v.id}`);
}
