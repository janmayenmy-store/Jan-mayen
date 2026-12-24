/**
 * The SST-02 Sales Tax / Service Tax return, as amended in 2025 (Royal Malaysian Customs Department form
 * "BORANG SST-02 AMENDMENT 2025", 27.8.2025, from mysst.customs.gov.my). Item numbers, labels and formulas are
 * transcribed from that form; taxable periods and the due date follow the MySST "Filing Tax Returns" page.
 *
 * Pure functions only: used by the server (figures, exports) and by the browser (the worksheet's totals).
 */

export type ReturnKind = "sales_tax" | "service_tax";
export const RETURN_KIND_LABEL: Record<ReturnKind, string> = { sales_tax: "Sales tax", service_tax: "Service tax" };

/** Item 11's rate lines. 11(e) is a count of cards at RM 25 each, not a rate. */
export const RATE_ITEMS: Record<ReturnKind, { item: "11a" | "11b" | "11c" | "11d"; rate: number; label: string; ms: string }[]> = {
  sales_tax: [
    { item: "11a", rate: 0.05, label: "Taxable Goods at 5% Rate", ms: "Barang Bercukai Berkadar 5%" },
    { item: "11b", rate: 0.1, label: "Taxable Goods at 10% Rate", ms: "Barang Bercukai Berkadar 10%" },
  ],
  service_tax: [
    { item: "11c", rate: 0.06, label: "Taxable Services at 6% Rate", ms: "Perkhidmatan Bercukai Berkadar 6%" },
    { item: "11d", rate: 0.08, label: "Taxable Services at 8% Rate", ms: "Perkhidmatan Bercukai Berkadar 8%" },
  ],
};
export const GROUP_H_CARD_RM = 25;

/** A rate as a percentage label, e.g. 0.07 → "7%". */
export const pct = (rate: number) => `${Number((rate * 100).toFixed(4))}%`;

/** Which return a rate charged at checkout belongs to, or null for a rate that is not on the form. */
export function kindOfRate(rate: number): ReturnKind | null {
  for (const kind of ["sales_tax", "service_tax"] as const) if (RATE_ITEMS[kind].some((r) => Math.abs(r.rate - rate) < 1e-6)) return kind;
  return null;
}

/* ───────────── Taxable periods ───────────── */

const pad = (n: number) => String(n).padStart(2, "0");
const lastDay = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();
const endOf = (y: number, m: number) => `${y}-${pad(m)}-${pad(lastDay(y, m))}`;
const shift = (y: number, m: number, by: number) => {
  const t = y * 12 + (m - 1) + by;
  return [Math.floor(t / 12), (t % 12) + 1] as const;
};

/** The month a financial year ends in, from the month it starts in (1–12). */
export const yearEndMonth = (financialYearStartMonth: number) => ((financialYearStartMonth + 10) % 12) + 1;

export type TaxablePeriod = { start: string; end: string; due: string; first: boolean };

/**
 * Returns are filed every two months. A taxable period ends in a month that is odd when the financial year ends in
 * an odd month, and even when it ends in an even month; the first period runs from the registration date to the
 * end of the first such month. The return and payment are due by the last day of the month after the period.
 */
export function periodContaining(date: string, financialYearStartMonth: number, registeredFrom?: string | null): TaxablePeriod | null {
  if (registeredFrom && date < registeredFrom) return null;
  const parity = yearEndMonth(financialYearStartMonth) % 2;
  const [y, m] = [Number(date.slice(0, 4)), Number(date.slice(5, 7))];
  const [ey, em] = m % 2 === parity ? [y, m] : shift(y, m, 1);
  const [sy, sm] = shift(ey, em, -1);
  let start = `${sy}-${pad(sm)}-01`;
  let first = false;
  if (registeredFrom && registeredFrom > start) {
    start = registeredFrom;
    first = true;
  }
  const [dy, dm] = shift(ey, em, 1);
  return { start, end: endOf(ey, em), due: endOf(dy, dm), first };
}

/** The current period and the `count` − 1 before it, newest first, none before registration. */
export function recentPeriods(today: string, financialYearStartMonth: number, registeredFrom: string | null, count = 12): TaxablePeriod[] {
  const out: TaxablePeriod[] = [];
  let p = periodContaining(registeredFrom && today < registeredFrom ? registeredFrom : today, financialYearStartMonth, registeredFrom);
  while (p && out.length < count) {
    out.push(p);
    if (p.first) break;
    const [y, m] = [Number(p.start.slice(0, 4)), Number(p.start.slice(5, 7))];
    const [py, pm] = shift(y, m, -1);
    p = periodContaining(`${py}-${pad(pm)}-01`, financialYearStartMonth, registeredFrom);
  }
  return out;
}

/* ───────────── Items and formulas ───────────── */

/** Figures the ERP derives from its records for one return. */
export type Sst02Figures = {
  kind: ReturnKind;
  /** Item 11 by rate: value of taxable sales or services, and the tax Shopify charged on them. */
  rates: { item: string; rate: number; value: number; taxCharged: number; orders: number }[];
  /** 13(a): tax refunded to customers in the period on orders charged at this return's rates. */
  creditNoteTax: number;
};

/** Items the ERP does not track, entered by the person preparing the return. */
export type Sst02Entries = {
  /** 11(e): number of credit or charge cards (service tax, Item 1 Group H). */
  cards: number;
  /** 13(a) as entered, when it differs from the ERP figure (null = use the ERP figure). */
  creditNoteTax: number | null;
  salesTaxDeduction: number; // 13(b)
  serviceTaxDeduction: number; // 13(c)
  badDebtRelief: number; // 13(d)
  salesTaxAdjustment: number; // 13A
  penaltyPct: number; // 15
};
export const NO_ENTRIES: Sst02Entries = { cards: 0, creditNoteTax: null, salesTaxDeduction: 0, serviceTaxDeduction: 0, badDebtRelief: 0, salesTaxAdjustment: 0, penaltyPct: 0 };

const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

export type Sst02Totals = {
  item11: { item: string; label: string; ms: string; rate: number | null; base: number; tax: number; taxCharged: number | null }[];
  item12: number;
  item13: { a: number; b: number; c: number; d: number; A: number };
  item14: number;
  item15: { pct: number; amount: number };
  item16: number;
};

/** Items 11 to 16, with the form's formulas: (12) = [11(a)+11(b)] or [11(c)+11(d)+11(e)]; (14) = (12) − (13a) − (13b) − (13c) − (13A); (16) = (14) + (15). */
export function sst02Totals(f: Sst02Figures, e: Sst02Entries): Sst02Totals {
  const item11: Sst02Totals["item11"] = RATE_ITEMS[f.kind].map((ri) => {
    const got = f.rates.find((x) => x.item === ri.item);
    const base = r2(got?.value ?? 0);
    return { item: ri.item, label: ri.label, ms: ri.ms, rate: ri.rate, base, tax: r2(base * ri.rate), taxCharged: r2(got?.taxCharged ?? 0) };
  });
  if (f.kind === "service_tax") {
    const cards = Math.max(0, Math.floor(e.cards || 0));
    item11.push({ item: "11e", label: "Taxable Services Item 1, Group H", ms: "Perkhidmatan Bercukai Butiran 1, Kumpulan H", rate: null, base: cards, tax: r2(cards * GROUP_H_CARD_RM), taxCharged: null });
  }
  const item12 = r2(item11.reduce((a, x) => a + x.tax, 0));
  const item13 = {
    a: r2(e.creditNoteTax ?? f.creditNoteTax),
    b: r2(e.salesTaxDeduction || 0),
    c: r2(e.serviceTaxDeduction || 0),
    d: r2(e.badDebtRelief || 0),
    A: r2(e.salesTaxAdjustment || 0),
  };
  // As printed on the 2025 form: 13(d) is declared but not part of item 14's formula.
  const item14 = r2(item12 - item13.a - item13.b - item13.c - item13.A);
  const pct = Math.max(0, e.penaltyPct || 0);
  const item15 = { pct, amount: item14 > 0 ? r2((item14 * pct) / 100) : 0 };
  return { item11, item12, item13, item14, item15, item16: r2(item14 + item15.amount) };
}

/** Parts and items the ERP does not fill, as they appear on the form. */
export const NOT_TRACKED: { part: string; items: string[] }[] = [
  { part: "Part B1", items: ["(7) Customs Tariff Code / Service Type Code", "(9) Value of Goods (For Own Used / Disposed) / Values of Free Services"] },
  { part: "Part C: Goods under Schedule 2, Sales Tax Order (Tax Rate) 2018", items: ["17) Sales at specific rates per litre, per kilogram and ad valorem"] },
  {
    part: "Part D: Sales / services exempted from tax / non-taxable service",
    items: [
      "18(a) Export / Special Area / Designated Area",
      "18(b) Local sales exempted under the Sales Tax (Person Exempted From Payment of Sales Tax) Order 2018: Schedules A, B and C",
      "18(c) Value of exempted taxable services: B2B, group relief, other exemption",
      "18(d) Total value of non-taxable services",
      "18(e) Sales exempted under subsection 35(3) and / or section 61A Sales Tax Act 2018",
    ],
  },
  { part: "Part E: Purchases under Schedule C, Sales Tax (Person Exempted From Payment of Sales Tax) Order 2018", items: ["19) Items 1 and 2", "20) Items 3 and 4", "21) Item 5"] },
  { part: "Part F: Declarations", items: ["22) to 26) Date, declarant's name, identity card or passport no., designation and telephone no."] },
];
