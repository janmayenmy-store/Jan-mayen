import { z } from "zod";
import { route, tableResponse, zFormat } from "@/lib/api";
import { formatPeriod, parsePeriod } from "@/lib/dates";
import { listPosts, serviceLabel } from "@/lib/services/social-queries";

const query = z.object({
  period: z.string().optional(),
  from: z.string().optional(),
  to: z.string().optional(),
  channel: z.string().uuid().optional(),
  campaign: z.string().optional(),
  source: z.enum(["buffer", "csv"]).optional(),
  q: z.string().max(100).optional(),
  sort: z.string().optional(),
  format: zFormat.default("csv"),
});

export const GET = route({ permission: "social.view", query }, async ({ query }) => {
  const p = parsePeriod(query, "30d");
  const { rows } = await listPosts({ ...query, from: p.start, to: p.end, page: 1, pageSize: 50_000 });
  return tableResponse(
    {
      name: "Posts",
      columns: [
        { key: "sentAt", label: "Sent", format: "datetime" },
        { key: "network", label: "Network", width: 12 },
        { key: "channel", label: "Channel", width: 20 },
        { key: "format", label: "Format", width: 10 },
        { key: "text", label: "Text", width: 50 },
        { key: "link", label: "Link", width: 30 },
        { key: "reach", label: "Reach", format: "integer" },
        { key: "impressions", label: "Impressions", format: "integer" },
        { key: "views", label: "Views", format: "integer" },
        { key: "clicks", label: "Clicks", format: "integer" },
        { key: "engagements", label: "Engagements", format: "integer" },
        { key: "engagementRate", label: "Eng. rate", format: "percent" },
        { key: "campaign", label: "Campaign", width: 24 },
        { key: "source", label: "Source", width: 8 },
        { key: "metricsUpdatedAt", label: "Metrics as at", format: "datetime" },
      ],
      rows: rows.map((r) => ({ ...r, network: serviceLabel(r.service), text: r.text?.slice(0, 500) ?? "" })),
    },
    query.format,
    {
      title: "Social posts",
      fileBase: "social-posts",
      meta: [{ label: "Period", value: formatPeriod(p) }],
      notes: [
        "Metrics as reported by Buffer (refreshed about daily) or imported from CSV. An empty cell means the network does not report that metric; it is not zero.",
        "Engagement, views and clicks are not sales.",
      ],
    },
  );
});
