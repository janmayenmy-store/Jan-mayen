import { z } from "zod";
import { route, tableResponse, zFormat } from "@/lib/api";
import { formatPeriod, parsePeriod } from "@/lib/dates";
import { discountCodeUsage, salesBySource, utmCampaignUsage } from "@/lib/services/marketing";

const query = z.object({
  view: z.enum(["source", "codes", "utm"]).default("source"),
  touch: z.enum(["last", "first"]).default("last"),
  period: z.string().optional(),
  from: z.string().optional(),
  to: z.string().optional(),
  format: zFormat.default("csv"),
});

export const GET = route({ permission: "marketing.view", query }, async ({ query }) => {
  const p = parsePeriod(query, "30d");
  const meta = [{ label: "Period", value: formatPeriod(p) }];
  const notes = ["Net sales = gross sales − discounts − returns refunded on these orders, excluding tax and shipping.", "Order counts show where orders came from; they are not proof that a channel caused the sale."];
  if (query.view === "codes") {
    return tableResponse(
      {
        name: "Discount codes",
        columns: [
          { key: "code", label: "Code", width: 18 },
          { key: "orders", label: "Orders", format: "integer" },
          { key: "discounts", label: "Discounts (RM)", format: "money" },
          { key: "net", label: "Net sales (RM)", format: "money" },
          { key: "campaigns", label: "Campaign", width: 30 },
        ],
        rows: await discountCodeUsage(p),
      },
      query.format,
      { title: "Discount code usage", fileBase: "discount-codes", meta, notes: [...notes, "Discounts are per order: an order using two codes shows its full discount under both."] },
    );
  }
  if (query.view === "utm") {
    return tableResponse(
      {
        name: "UTM campaigns",
        columns: [
          { key: "utm", label: "utm_campaign", width: 24 },
          { key: "orders", label: "Orders", format: "integer" },
          { key: "net", label: "Net sales (RM)", format: "money" },
          { key: "campaigns", label: "ERP campaign", width: 30 },
        ],
        rows: await utmCampaignUsage(p),
      },
      query.format,
      { title: "UTM campaign values on orders", fileBase: "utm-campaigns", meta, notes },
    );
  }
  return tableResponse(
    {
      name: "Sales by source",
      columns: [
        { key: "source", label: query.touch === "first" ? "First-visit source" : "Last-visit source", width: 24 },
        { key: "medium", label: "Medium", width: 14 },
        { key: "orders", label: "Orders", format: "integer" },
        { key: "discounts", label: "Discounts (RM)", format: "money" },
        { key: "net", label: "Net sales (RM)", format: "money" },
      ],
      rows: await salesBySource(p, query.touch),
    },
    query.format,
    { title: "Sales by traffic source", fileBase: "sales-by-source", meta: [...meta, { label: "Touch", value: query.touch === "first" ? "First visit" : "Last visit" }], notes },
  );
});
