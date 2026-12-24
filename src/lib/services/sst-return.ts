/**
 * SST-02 return figures from the ERP's records, for one taxable period and one return (sales tax or service
 * tax; the form is filed separately for each).
 *
 * What the ERP knows comes from Shopify: the tax charged at checkout per order (tax lines with their rate), the
 * value of the lines and shipping it was charged on, and the tax refunded. Everything else on the form (tariff
 * and service codes, own use and disposals, deductions other than refunds, exemptions, Schedule 2 goods, the
 * declaration) is not tracked and is entered by the person preparing the return. Nothing is assumed: an order
 * whose tax cannot be placed on one line of the form is listed for review and left out of the figures.
 */
import { sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { formatDate, periodBounds, type Period } from "@/lib/dates";
import type { ReportDoc } from "@/lib/export";
import { getSettings } from "@/lib/settings";
import { NOT_TRACKED, RATE_ITEMS, RETURN_KIND_LABEL, kindOfRate, pct, periodContaining, recentPeriods, sst02Totals, type ReturnKind, type Sst02Entries, type Sst02Figures } from "@/lib/sst/sst02";
import { DomainError } from "@/lib/errors";

export class SstReturnError extends DomainError {}

const sen = (v: unknown) => Math.round(Number(v ?? 0) * 100);
const rm = (s: number) => s / 100;

/** The taxes the business is registered for, the registration date and the taxable periods to choose from. */
export async function sstRegistration(today: string) {
  const acc = await getSettings("accounting");
  const kinds: ReturnKind[] = !acc.sstRegistered ? [] : acc.sstRegisteredFor === "both" ? ["sales_tax", "service_tax"] : [acc.sstRegisteredFor];
  const from = acc.sstRegisteredFrom || null;
  return { registered: acc.sstRegistered, kinds, registeredFrom: from, financialYearStartMonth: acc.financialYearStartMonth, periods: acc.sstRegistered ? recentPeriods(today, acc.financialYearStartMonth, from) : [] };
}

export type ReviewItem = { orderId: string; orderNumber: string; reason: string; tax: number };

export async function sst02Figures(kind: ReturnKind, p: Period) {
  const reg = await sstRegistration(p.end);
  if (!reg.registered) throw new SstReturnError("The business is not marked as SST-registered (Settings → Business rules)");
  if (!reg.kinds.includes(kind)) throw new SstReturnError(`The business is not registered for ${RETURN_KIND_LABEL[kind].toLowerCase()} (Settings → Business rules)`);
  const expected = periodContaining(p.start, reg.financialYearStartMonth, reg.registeredFrom);
  if (!expected || expected.start !== p.start || expected.end !== p.end) throw new SstReturnError(`${p.start} to ${p.end} is not a taxable period for this registration`);
  const { from, to } = periodBounds(p);

  const orders = (
    await db().execute(sql`
      SELECT o.id, o.order_number, o.shipping_income, o.total_tax,
             COALESCE((SELECT SUM(l.net_amount) FROM order_lines l WHERE l.order_id = o.id AND l.tax_amount <> 0), 0) AS taxed_lines,
             COALESCE((SELECT SUM(l.tax_amount) FROM order_lines l WHERE l.order_id = o.id), 0) AS line_tax,
             (SELECT json_agg(json_build_object('title', t.title, 'rate', t.rate, 'amount', t.amount)) FROM order_tax_lines t WHERE t.order_id = o.id AND t.amount <> 0) AS tax_lines
      FROM orders o
      WHERE o.processed_at >= ${from} AND o.processed_at < ${to} AND NOT o.is_excluded
        AND EXISTS (SELECT 1 FROM order_tax_lines t WHERE t.order_id = o.id AND t.amount <> 0)
      ORDER BY o.processed_at
    `)
  ).rows as { id: string; order_number: string; shipping_income: string; total_tax: string; taxed_lines: string; line_tax: string; tax_lines: { title: string; rate: string | null; amount: string }[] }[];

  const review: ReviewItem[] = [];
  const byItem = new Map<string, { value: number; tax: number; orders: number }>();
  const b1 = new Map<string, { description: string; rate: number; value: number; orders: number }>();
  const orderKind = new Map<string, ReturnKind | null>();
  for (const o of orders) {
    const taxSen = o.tax_lines.reduce((a, t) => a + sen(t.amount), 0);
    const rates = [...new Set(o.tax_lines.map((t) => (t.rate === null ? "none" : Number(t.rate).toFixed(6))))];
    const rate = rates.length === 1 && rates[0] !== "none" ? Number(rates[0]) : null;
    const k = rate === null ? null : kindOfRate(rate);
    if (rate === null || !k) {
      orderKind.set(o.id, null);
      review.push({ orderId: o.id, orderNumber: o.order_number, tax: rm(taxSen), reason: rates.length > 1 ? `Charged at more than one rate (${rates.map((r) => (r === "none" ? "no rate" : pct(Number(r)))).join(", ")}); the value cannot be split by rate` : rate === null ? "Tax charged without a rate" : `Rate ${pct(rate)} is not on the SST-02 form` });
      continue;
    }
    orderKind.set(o.id, k);
    if (!reg.kinds.includes(k)) {
      review.push({ orderId: o.id, orderNumber: o.order_number, tax: rm(taxSen), reason: `Charged ${pct(rate)} ${RETURN_KIND_LABEL[k].toLowerCase()}, which the business is not registered for` });
      continue;
    }
    if (k !== kind) continue;
    // Shipping was taxed when the order's tax is more than its lines' tax.
    const shippingTaxed = sen(o.total_tax) - sen(o.line_tax) > 0;
    const valueSen = sen(o.taxed_lines) + (shippingTaxed ? sen(o.shipping_income) : 0);
    const item = RATE_ITEMS[kind].find((ri) => Math.abs(ri.rate - rate) < 1e-6)!.item;
    const cur = byItem.get(item) ?? { value: 0, tax: 0, orders: 0 };
    byItem.set(item, { value: cur.value + valueSen, tax: cur.tax + taxSen, orders: cur.orders + 1 });
    const description = [...new Set(o.tax_lines.map((t) => t.title))].join(" + ");
    const key = `${description}|${rate}`;
    const row = b1.get(key) ?? { description, rate, value: 0, orders: 0 };
    b1.set(key, { ...row, value: row.value + valueSen, orders: row.orders + 1 });
  }

  const refunds = (
    await db().execute(sql`
      SELECT r.order_id, o.order_number, r.tax_refunded,
             (SELECT json_agg(DISTINCT t.rate) FROM order_tax_lines t WHERE t.order_id = o.id AND t.amount <> 0) AS rates
      FROM order_refunds r JOIN orders o ON o.id = r.order_id
      WHERE r.refunded_at >= ${from} AND r.refunded_at < ${to} AND NOT o.is_excluded AND r.tax_refunded <> 0
      ORDER BY r.refunded_at
    `)
  ).rows as { order_id: string; order_number: string; tax_refunded: string; rates: (string | null)[] | null }[];
  let creditSen = 0;
  for (const r of refunds) {
    const rates = [...new Set((r.rates ?? []).map((x) => (x === null ? "none" : Number(x).toFixed(6))))];
    const k = rates.length === 1 && rates[0] !== "none" ? kindOfRate(Number(rates[0])) : null;
    if (k === kind) creditSen += sen(r.tax_refunded);
    else if (k === null && !review.some((x) => x.orderId === r.order_id)) review.push({ orderId: r.order_id, orderNumber: r.order_number, tax: -rm(sen(r.tax_refunded)), reason: "Tax refunded on an order that cannot be placed on one rate" });
  }

  const figures: Sst02Figures = {
    kind,
    rates: RATE_ITEMS[kind].map((ri) => {
      const x = byItem.get(ri.item);
      return { item: ri.item, rate: ri.rate, value: rm(x?.value ?? 0), taxCharged: rm(x?.tax ?? 0), orders: x?.orders ?? 0 };
    }),
    creditNoteTax: rm(creditSen),
  };
  const company = await getSettings("company");
  return {
    kind,
    period: p,
    due: expected.due,
    first: expected.first,
    sstNo: company.sstNo || null,
    name: company.legalName,
    figures,
    b1: [...b1.values()].map((r) => ({ ...r, value: rm(r.value) })),
    review,
  };
}

export type Sst02Return = Awaited<ReturnType<typeof sst02Figures>>;

const ITEM13 = [
  { key: "a", item: "13(a)", label: "Tax Deduction from Credit Note" },
  { key: "b", item: "13(b)", label: "Sales Tax Deduction" },
  { key: "c", item: "13(c)", label: "Service Tax Deduction" },
  { key: "d", item: "13(d)", label: "Total Tax Value of Bad Debt Relief" },
  { key: "A", item: "13A", label: "Adjustment under Sales Tax Deduction" },
] as const;

/** The return laid out by the form's items, for Excel, PDF or CSV. */
export function sst02Doc(ret: Sst02Return, entries: Sst02Entries): ReportDoc {
  const t = sst02Totals(ret.figures, entries);
  const entered = (v: number) => (v ? "Entered by the preparer" : "Not tracked in the ERP; enter if any");
  const item13Source: Record<string, string> = {
    a: entries.creditNoteTax === null ? "ERP: tax refunded on Shopify refunds in the period" : `Entered by the preparer (ERP figure RM ${ret.figures.creditNoteTax.toFixed(2)})`,
    b: entered(t.item13.b),
    c: entered(t.item13.c),
    d: `${entered(t.item13.d)}. Not in item 14's formula as printed on the form`,
    A: entered(t.item13.A),
  };
  const rows: Record<string, unknown>[] = [
    ...t.item11.map((x) => ({
      item: x.item.replace(/^11(.)$/, "11($1)"),
      label: `${x.item.replace(/^11(.)$/, "11($1)")} ${x.label}`,
      base: x.rate === null ? null : x.base,
      rate: x.rate,
      amount: x.tax,
      source: x.rate === null ? (x.base ? `${x.base} card(s) at RM 25, entered by the preparer` : "Not tracked in the ERP; enter if any") : `ERP: Shopify orders charged ${pct(x.rate)}; Shopify charged RM ${(x.taxCharged ?? 0).toFixed(2)}`,
    })),
    { item: "12", label: "12 Total Value of Tax Payable", amount: t.item12, source: ret.kind === "sales_tax" ? "(12) = 11(a) + 11(b)" : "(12) = 11(c) + 11(d) + 11(e)", kind: "total" },
    ...ITEM13.map((x) => ({ item: x.item, label: `${x.item} ${x.label}`, amount: t.item13[x.key], source: item13Source[x.key] })),
    { item: "14", label: "14 Total Tax Payable Before Penalty Imposed", amount: t.item14, source: "(14) = (12) - (13a) - (13b) - (13c) - (13A)", kind: "total" },
    { item: "15", label: "15 Penalty Rate / Penalty Amount", rate: t.item15.pct / 100, amount: t.item15.amount, source: t.item15.pct ? "Rate entered by the preparer" : "None entered" },
    { item: "16", label: "16 Total of Tax Payable Inclusive Penalty", amount: t.item16, source: "(16) = (14) + (15)", kind: "total" },
  ];
  const valueLabel = ret.kind === "sales_tax" ? "(8) Value of Taxable Goods Sold" : "(10) Value of Taxable Service";
  return {
    title: `SST-02 ${RETURN_KIND_LABEL[ret.kind]} Return`,
    subtitle: `${formatDate(ret.period.start)} – ${formatDate(ret.period.end)}`,
    meta: [
      { label: "1) Type of return", value: RETURN_KIND_LABEL[ret.kind] },
      { label: "SST registration no.", value: ret.sstNo ?? "Not set (Settings > Company)" },
      { label: "2) Name of registered manufacturer / registered person", value: ret.name },
      { label: "3) Taxable period", value: `${formatDate(ret.period.start)} to ${formatDate(ret.period.end)}${ret.first ? " (first period)" : ""}` },
      { label: "4) Return and payment due date", value: formatDate(ret.due) },
    ],
    kpis: [
      { label: "(12) Tax payable", value: t.item12, format: "money" },
      { label: "(14) Before penalty", value: t.item14, format: "money" },
      { label: "(16) Payable", value: t.item16, format: "money" },
    ],
    sheets: [
      {
        name: "Part B2",
        columns: [
          { key: "label", label: "Item", width: 46 },
          { key: "base", label: "Value of taxable sales / service", format: "money" },
          { key: "rate", label: "Tax rate", format: "percent" },
          { key: "amount", label: "RM", format: "money" },
          { key: "source", label: "Source", width: 48 },
        ],
        rows,
        note: "Item 11's tax is the value at the rate, as the form computes it; the tax Shopify charged is shown for comparison.",
      },
      {
        name: "Part B1",
        columns: [
          { key: "no", label: "(5) No.", format: "integer" },
          { key: "description", label: "(6) Description (as charged in Shopify)", width: 36 },
          { key: "code", label: "(7) Tariff / service type code", width: 22 },
          { key: "value", label: valueLabel, format: "money" },
          { key: "ownUse", label: "(9) Own use / disposed / free services", width: 22 },
          { key: "orders", label: "Orders", format: "integer" },
        ],
        rows: [
          ...ret.b1.map((r, i) => ({ no: i + 1, description: `${r.description} (${pct(r.rate)})`, code: "Enter in MySST", value: r.value, ownUse: "Not tracked", orders: r.orders })),
          { description: "Total", value: ret.b1.reduce((a, r) => a + r.value, 0), kind: "total" },
        ],
      },
      ...(ret.review.length
        ? [
            {
              name: "Orders to review",
              columns: [
                { key: "orderNumber", label: "Order", width: 14 },
                { key: "tax", label: "Tax", format: "money" as const },
                { key: "reason", label: "Why it is not in the figures", width: 70 },
              ],
              rows: ret.review,
              note: "Left out of the figures above. Decide with your tax agent where each belongs and adjust the return.",
            },
          ]
        : []),
      {
        name: "Not filled by the ERP",
        columns: [
          { key: "part", label: "Part", width: 60 },
          { key: "item", label: "Item", width: 80 },
        ],
        rows: NOT_TRACKED.flatMap((p) => p.items.map((item) => ({ part: p.part, item }))),
        note: "Complete these in MySST. If there is nothing to declare, the form asks for 0.",
      },
    ],
    notes: [
      "Layout and formulas from the SST-02 form as amended in 2025 (Royal Malaysian Customs Department). File in MySST.",
      "Values are from Shopify orders placed in the period, excluding tax, with shipping where shipping was taxed. Tax refunded on refunds made in the period is shown as 13(a); confirm a credit note was issued for each.",
      "This is a worksheet for the preparer, not a filed return. Check it with your tax agent.",
    ],
  };
}
