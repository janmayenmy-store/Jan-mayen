import { route } from "@/lib/api";
import { importRates } from "@/lib/services/fx";
import { RATE_IMPORT_SCHEMA } from "@/lib/services/fx-schemas";

/** Imports rates from CSV (currency, date, rate). All rows are checked first; nothing is saved if any is wrong. */
export const POST = route({ permission: "accounting.manage", body: RATE_IMPORT_SCHEMA }, async ({ body, user }) => {
  const r = await importRates(user.id, body.text);
  return { message: `${r.saved} rate${r.saved === 1 ? "" : "s"} imported for ${r.currencies.join(", ")}${r.replaced ? `; ${r.replaced} replaced rates already held` : ""}.` };
});
