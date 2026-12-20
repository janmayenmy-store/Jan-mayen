import { route } from "@/lib/api";
import { convertLegacySupplierExpenses } from "@/lib/services/accounting";

/** Gives unpaid supplier expenses recorded before Phase 0 a supplier invoice record (no new ledger entry). */
export const POST = route({ permission: "accounting.manage" }, async ({ user }) => {
  const r = await convertLegacySupplierExpenses(user.id);
  return { message: r.converted ? `${r.converted} expense(s) now have supplier invoices; pay or allocate them under Purchasing.` : "Nothing to convert." };
});
