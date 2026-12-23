import { z } from "zod";
import { documentResponse, route, zDate, zFormat } from "@/lib/api";
import { fixedAssetScheduleDoc } from "@/lib/services/fixed-asset-schedule";
import { yearFor } from "@/lib/services/tax-computation";

const query = z.object({ yearEnd: zDate, format: zFormat.default("xlsx") });

/** Fixed asset schedule for the financial year ending on `yearEnd`. */
export const GET = route({ permission: "accounting.view", query }, async ({ query }) => {
  const y = await yearFor(query.yearEnd);
  return documentResponse(await fixedAssetScheduleDoc(y), query.format, `fixed-asset-schedule-${y.end}`);
});
