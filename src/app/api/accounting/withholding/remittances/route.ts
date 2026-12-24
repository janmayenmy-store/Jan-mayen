import { route } from "@/lib/api";
import { recordRemittance, remittanceInput } from "@/lib/services/withholding-tax";

/** Records withholding tax paid to LHDN on one form. */
export const POST = route({ permission: "accounting.manage", body: remittanceInput }, async ({ body, user }) => {
  const r = await recordRemittance(user.id, body);
  const late = r.late.length ? ` ${r.late.length} item(s) were paid after LHDN's deadline; LHDN may add 10% of the late amount.` : "";
  return { ok: true, id: r.remittance.id, message: `Recorded ${r.remittance.remittanceNo}: RM ${r.remittance.amountMyr} on ${r.remittance.form}.${late}` };
});
