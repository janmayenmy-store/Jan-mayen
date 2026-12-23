import { z } from "zod";
import { fileResponse, route, zDate } from "@/lib/api";
import { can } from "@/lib/auth/rbac";
import { toPdfPack, toXlsxPack } from "@/lib/export";
import { yearFor } from "@/lib/services/tax-computation";
import { yearEndPack } from "@/lib/services/year-end-pack";

const query = z.object({ yearEnd: zDate, format: z.enum(["xlsx", "pdf"]).default("xlsx") });

/** Every report for a financial year, as at its last day, in one Excel workbook or PDF for the tax agent. */
export const GET = route({ permission: "accounting.view", query }, async ({ query, user }) => {
  const y = await yearFor(query.yearEnd);
  const { pack, docs } = await yearEndPack(y, (p) => can(user.role, p), user.name);
  const base = `year-end-pack-${y.end}`;
  if (query.format === "pdf") return fileResponse(await toPdfPack(pack, docs), `${base}.pdf`, "application/pdf");
  return fileResponse(await toXlsxPack(pack, docs), `${base}.xlsx`, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
});
