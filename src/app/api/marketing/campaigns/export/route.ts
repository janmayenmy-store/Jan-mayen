import { z } from "zod";
import { route, tableResponse, zFormat } from "@/lib/api";
import { can } from "@/lib/auth/rbac";
import { campaignPerformance } from "@/lib/services/analytics/marketing";

export const GET = route({ permission: "marketing.view", query: z.object({ status: z.string().optional(), format: zFormat.default("csv") }) }, async ({ user, query }) => {
  const fin = can(user.role, "dashboard.financials") || can(user.role, "reports.financial");
  const rows = (await campaignPerformance()).filter((c) => !query.status || c.status === query.status);
  return tableResponse(
    {
      name: "Campaigns",
      columns: [
        { key: "code", label: "Code", width: 12 },
        { key: "name", label: "Campaign", width: 26 },
        { key: "status", label: "Status", width: 10 },
        { key: "startDate", label: "Start", format: "date" },
        { key: "endDate", label: "End", format: "date" },
        { key: "budget", label: "Budget (RM)", format: "money" },
        { key: "spend", label: "Spend (RM)", format: "money" },
        { key: "attributedOrders", label: "Attributed orders", format: "integer" },
        { key: "attributedNetSales", label: "Attributed net sales (RM)", format: "money" },
        ...(fin ? [{ key: "attributedGrossProfit", label: "Attributed gross profit (RM)", format: "money" as const }] : []),
        { key: "roas", label: "ROAS", format: "number" },
        { key: "cpa", label: "CPA (RM)", format: "money" },
        { key: "newCustomers", label: "New customers", format: "integer" },
        { key: "posts", label: "Posts", format: "integer" },
        { key: "engagements", label: "Engagements", format: "integer" },
        { key: "sessions", label: "Sessions", format: "integer" },
        { key: "attributionRule", label: "Attribution rule", width: 40 },
      ],
      rows,
    },
    query.format,
    {
      title: "Campaign performance",
      fileBase: "campaigns",
      notes: [
        "Attributed = orders whose last-visit UTM campaign matches the campaign, or that used one of its discount codes, placed between the start date and 7 days after the end date.",
        "Spend = posted expenses linked to the campaign, including non-recoverable tax. ROAS = attributed net sales ÷ spend. CPA = spend ÷ attributed orders.",
        "Engagement, reach and sessions are shown for context and are never counted as sales. An order can match more than one campaign when they share a code or UTM value.",
      ],
    },
  );
});
