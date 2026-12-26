import { z } from "zod";
import { documentResponse, route, zFormat } from "@/lib/api";
import { localDate, parsePeriod } from "@/lib/dates";
import { listVouchers, voucherRegisterDoc } from "@/lib/services/vouchers";

const query = z.object({
  format: zFormat.default("xlsx"),
  period: z.string().optional(),
  from: z.string().optional(),
  to: z.string().optional(),
  status: z.string().optional(),
  kind: z.string().optional(),
  q: z.string().optional(),
});

/** The payment voucher register (CSV, Excel or PDF). */
export const GET = route({ permission: "accounting.view", query }, async ({ query }) => {
  const period = parsePeriod(query, "ytd");
  const rows = await listVouchers({ status: query.status, kind: query.kind, from: period.start, to: period.end, q: query.q, limit: 5000 });
  return documentResponse(voucherRegisterDoc(rows, `${period.start} to ${period.end}`), query.format, `payment-vouchers-${localDate()}`);
});
