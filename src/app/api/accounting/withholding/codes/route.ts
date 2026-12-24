import { route } from "@/lib/api";
import { codeInput, saveWithholdingCode } from "@/lib/services/withholding-tax";

/** Adds a withholding tax code. A finance control: saving confirms the rate, so Finance Manager and above. */
export const POST = route({ permission: "accounting.lock", body: codeInput }, async ({ body, user }) => {
  const row = await saveWithholdingCode(user.id, null, body);
  return { ok: true, id: row.id, message: `Saved ${row.code} at ${Number(row.ratePct)}% (${row.form}), confirmed by you.` };
});
