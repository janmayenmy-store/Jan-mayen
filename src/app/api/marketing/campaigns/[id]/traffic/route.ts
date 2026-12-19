import { z } from "zod";
import { route, zUuid, notFound } from "@/lib/api";
import { campaignExists, importTrafficCsv, recordTraffic, trafficInput } from "@/lib/services/marketing";

/**
 * Sessions for a campaign, entered by hand or imported from a CSV (Shopify Analytics or Google Analytics
 * export filtered to the campaign). Used only for the conversion rate; never to estimate sales.
 */
const csvBody = z.object({ csv: z.string().min(1, "The file is empty").max(2_000_000, "The file is too large") });
// Pick the schema by shape first so validation errors point at the right field (a union reports only "Invalid input").
const body = z.record(z.string(), z.unknown());

export const POST = route({ permission: "marketing.manage", body }, async ({ params, body: raw, user }) => {
  const id = zUuid.parse(params.id);
  if (!(await campaignExists(id))) throw notFound("Campaign");
  if ("csv" in raw) {
    const { csv } = csvBody.parse(raw);
    const res = await importTrafficCsv(user.id, id, csv);
    return { ...res, message: `${res.imported} day(s) imported${res.skipped.length ? `, ${res.skipped.length} row(s) skipped` : ""}.` };
  }
  const entry = trafficInput.parse(raw);
  await recordTraffic(user.id, id, [entry], "manual");
  return { message: `Sessions for ${entry.date} saved.` };
});
