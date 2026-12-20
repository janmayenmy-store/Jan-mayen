import { eq } from "drizzle-orm";
import { PeriodFilter } from "@/components/forms/filters";
import { Card, CardBody, CardHeader, Table } from "@/components/ui";
import { requireUser } from "@/lib/auth/session";
import { can, type Permission } from "@/lib/auth/rbac";
import { db, schema } from "@/lib/db";
import { formatPeriod, parsePeriod } from "@/lib/dates";
import { readParams, type SearchParams } from "@/lib/page";
import { dimensionsFor } from "@/lib/services/analytics/views";

export const metadata = { title: "Exports by module" };

type Item = { name: string; detail: string; permission: Permission; href: string; formats?: ("csv" | "xlsx" | "pdf")[]; dated: boolean };

export default async function ReportLibraryPage({ searchParams }: { searchParams: SearchParams }) {
  const user = await requireUser("reports.view");
  const params = await readParams(searchParams);
  const period = parsePeriod(params, "mtd");
  const range = `from=${period.start}&to=${period.end}`;
  const custom = `period=custom&${range}`;
  const banks = can(user.role, "accounting.view")
    ? await db().select({ id: schema.bankAccounts.id, name: schema.bankAccounts.name }).from(schema.bankAccounts).where(eq(schema.bankAccounts.isActive, true)).orderBy(schema.bankAccounts.name)
    : [];

  const groups: { title: string; items: Item[] }[] = [
    {
      title: "Sales and orders",
      items: [
        ...dimensionsFor(user.role).map((d) => ({ name: `Sales by ${d.label.toLowerCase()}`, detail: "Orders, units, gross and net sales, discounts, returns (profit where your role allows)", permission: "sales.view" as Permission, href: `/api/sales/export?dim=${d.id}&${range}`, dated: true })),
        { name: "Orders", detail: "Every order in the period with payment and fulfilment status", permission: "orders.view", href: `/api/orders/export?${range}`, dated: true },
      ],
    },
    {
      title: "Stock",
      items: [
        { name: "Stock list", detail: "Current stock by variant, size, colour and warehouse (value where your role allows)", permission: "inventory.view", href: "/api/inventory/export", dated: false },
        { name: "Stock movements", detail: "Every stock change in the period with its source document", permission: "inventory.view", href: `/api/inventory/movements/export?${range}`, dated: true },
        { name: "Stock valuation", detail: `Units and value at the end of ${period.end}, from the movement history and the cost in force then, against the ledger`, permission: "inventory.valuation", href: `/api/inventory/valuation/export?asOf=${period.end}`, formats: ["xlsx", "pdf", "csv"], dated: true },
      ],
    },
    {
      title: "Purchasing",
      items: [
        { name: "Purchase report", detail: "Supplier invoices and credit notes by supplier, and goods received by product", permission: "purchasing.view", href: `/api/purchasing/report/export?${custom}`, formats: ["xlsx", "pdf", "csv"], dated: true },
      ],
    },
    {
      title: "Customers and marketing",
      items: [
        { name: "Customers", detail: "Customer list with segment, orders and spend (contains personal data)", permission: "customers.export", href: "/api/customers/export", dated: false },
        { name: "Campaign performance", detail: "Lifetime spend, attributed orders and sales, ROAS and CPA per campaign", permission: "marketing.view", href: "/api/marketing/campaigns/export", dated: false },
        { name: "Sales by traffic source", detail: "Orders and net sales by last-visit UTM source and medium", permission: "marketing.view", href: `/api/marketing/attribution/export?view=source&${custom}`, dated: true },
        { name: "Discount code usage", detail: "Orders, discounts and net sales per code, with its campaign", permission: "marketing.view", href: `/api/marketing/attribution/export?view=codes&${custom}`, dated: true },
        { name: "Social posts", detail: "Published posts with the metrics each network reported", permission: "social.view", href: `/api/social/posts/export?${custom}`, dated: true },
      ],
    },
    {
      title: "Accounting (management accounts)",
      items: [
        { name: "Profit and loss", detail: "Ledger profit and loss for the period", permission: "accounting.view", href: `/api/accounting/statements/export?view=pl&${custom}`, formats: ["pdf", "xlsx", "csv"], dated: true },
        { name: "Balance sheet", detail: `As at ${period.end}`, permission: "accounting.view", href: `/api/accounting/statements/export?view=bs&asOf=${period.end}`, formats: ["pdf", "xlsx", "csv"], dated: true },
        { name: "Cash flow", detail: "Cash movements by activity for the period", permission: "accounting.view", href: `/api/accounting/statements/export?view=cf&${custom}`, formats: ["pdf", "xlsx", "csv"], dated: true },
        { name: "Changes in equity", detail: "Capital, partners' current accounts, drawings and retained earnings, with a sheet per partner", permission: "accounting.view", href: `/api/accounting/equity/export?${custom}`, formats: ["pdf", "xlsx", "csv"], dated: true },
        { name: "Retained earnings", detail: "Profit, allocation to partners and balance carried forward, by financial year", permission: "accounting.view", href: "/api/accounting/equity/export?report=retained", formats: ["pdf", "xlsx", "csv"], dated: false },
        { name: "Trial balance", detail: "Opening balances, the period's debits and credits, and closing balances (within one financial year)", permission: "accounting.view", href: `/api/accounting/statements/export?view=tb&${custom}`, formats: ["pdf", "xlsx", "csv"], dated: true },
        { name: "General ledger", detail: "Every account's entries with opening, running and closing balances", permission: "accounting.view", href: `/api/accounting/ledger/export?${custom}`, formats: ["xlsx", "csv", "pdf"], dated: true },
        { name: "Journal", detail: "Every ledger line in the period", permission: "accounting.view", href: `/api/accounting/journal/export?${custom}`, dated: true },
        { name: "Expenses", detail: "Recorded expenses in the period", permission: "accounting.view", href: `/api/accounting/expenses/export?${custom}`, dated: true },
        { name: "Receivables", detail: "Unpaid customer balances by age, today", permission: "accounting.view", href: "/api/accounting/receivables/export", dated: false },
        { name: "Payables ageing", detail: `Supplier invoices owed at ${period.end} by days past due, with each supplier agreed to the ledger`, permission: "accounting.view", href: `/api/accounting/payables/export?asOf=${period.end}`, formats: ["xlsx", "pdf", "csv"], dated: true },
        ...banks.map((b) => ({ name: `Bank reconciliation: ${b.name}`, detail: `Statement balance agreed to the ledger at ${period.end}`, permission: "accounting.view" as Permission, href: `/api/accounting/bank-accounts/${b.id}/reconciliation?asOf=${period.end}`, formats: ["pdf", "xlsx", "csv"] as ("pdf" | "xlsx" | "csv")[], dated: true })),
        { name: "SST summary", detail: "Tax charged on Shopify orders by tax line, less tax refunded", permission: "accounting.view", href: `/api/accounting/sst/export?${custom}`, formats: ["xlsx", "pdf", "csv"], dated: true },
      ],
    },
  ];
  const visible = groups.map((g) => ({ ...g, items: g.items.filter((i) => can(user.role, i.permission)) })).filter((g) => g.items.length);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <PeriodFilter basePath="/reports/library" params={params} preset={period.preset} start={period.start} end={period.end} />
        <p className="text-[12px] text-mist">Dated exports use {formatPeriod(period)}. Only exports your role can open are listed.</p>
      </div>
      {visible.map((g) => (
        <Card key={g.title}>
          <CardHeader title={g.title} />
          <CardBody className="p-0">
            <Table>
              <thead>
                <tr>
                  <th>Export</th>
                  <th>Period</th>
                  <th className="r">Download</th>
                </tr>
              </thead>
              <tbody>
                {g.items.map((i) => (
                  <tr key={i.name}>
                    <td>
                      <span className="font-medium">{i.name}</span>
                      <div className="text-[11.5px] text-mist">{i.detail}</div>
                    </td>
                    <td className="text-[12px] text-graphite">{i.dated ? formatPeriod(period) : "Current"}</td>
                    <td className="r whitespace-nowrap text-[12px]">
                      <span className="inline-flex gap-3">
                        {(i.formats ?? ["csv", "xlsx", "pdf"]).map((f) => (
                          <a key={f} href={`${i.href}${i.href.includes("?") ? "&" : "?"}format=${f}`} className="font-medium text-graphite hover:text-ink" download>
                            {f === "xlsx" ? "Excel" : f.toUpperCase()}
                          </a>
                        ))}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </Table>
          </CardBody>
        </Card>
      ))}
    </div>
  );
}
