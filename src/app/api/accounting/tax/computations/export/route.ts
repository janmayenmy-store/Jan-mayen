import { z } from "zod";
import { documentResponse, route, zDate, zFormat } from "@/lib/api";
import { taxComputation, taxComputationDoc } from "@/lib/services/tax-computation";

const query = z.object({ yearEnd: zDate, format: zFormat.default("xlsx") });

/** The tax computation and capital allowance schedule for a financial year. */
export const GET = route({ permission: "accounting.view", query }, async ({ query }) => {
  const c = await taxComputation(query.yearEnd);
  return documentResponse(taxComputationDoc(c), query.format, `tax-computation-ya${c.yearOfAssessment}${c.record?.status === "final" ? "" : "-draft"}`);
});
