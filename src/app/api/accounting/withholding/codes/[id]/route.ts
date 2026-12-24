import { route, zUuid } from "@/lib/api";
import { codeInput, saveWithholdingCode } from "@/lib/services/withholding-tax";

/** Changes a code. Invoices already entered keep the rate they were entered with. */
export const PUT = route({ permission: "accounting.lock", body: codeInput }, async ({ params, body, user }) => {
  const row = await saveWithholdingCode(user.id, zUuid.parse(params.id), body);
  return { ok: true, message: `Saved ${row.code} at ${Number(row.ratePct)}% (${row.form}). Invoices already entered keep their rate.` };
});
