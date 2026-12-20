import { route } from "@/lib/api";
import { submitForPosting, submitResponse } from "@/lib/services/approvals";
import { SUPPLIER_PAYMENT_SCHEMA } from "@/lib/services/purchasing-schemas";

export const POST = route({ permission: "accounting.manage", body: SUPPLIER_PAYMENT_SCHEMA }, async ({ body, user }) => {
  return submitResponse(await submitForPosting("supplier_payment", body, user));
});
