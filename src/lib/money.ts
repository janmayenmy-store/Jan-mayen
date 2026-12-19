/**
 * Exact money arithmetic in integer sen (1 MYR = 100 sen). Postgres numeric values arrive as strings;
 * converting to sen avoids binary floating-point drift so totals always reconcile.
 */
export type Sen = number;

export function toSen(v: string | number | null | undefined): Sen {
  if (v === null || v === undefined || v === "") return 0;
  if (typeof v === "number") return Math.round(v * 100);
  const s = v.trim();
  const neg = s.startsWith("-");
  const [intPart, frac = ""] = s.replace(/^[-+]/, "").split(".");
  const fracPadded = (frac + "000").slice(0, 3);
  let sen = Number(intPart || "0") * 100 + Number(fracPadded.slice(0, 2));
  if (Number(fracPadded[2]) >= 5) sen += 1; // round half up on the third decimal
  return neg ? -sen : sen;
}

export const fromSen = (sen: Sen): string => {
  const neg = sen < 0;
  const abs = Math.abs(Math.round(sen));
  return `${neg ? "-" : ""}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, "0")}`;
};

export const toNumber = (v: string | number | null | undefined): number => (v === null || v === undefined || v === "" ? 0 : Number(v));

export const sumSen = (values: (string | number | null | undefined)[]): Sen => values.reduce<number>((a, v) => a + toSen(v), 0);

/** Multiplies a money amount by a quantity/ratio and rounds to the nearest sen. */
export const mulSen = (amount: string | number, factor: number): Sen => Math.round(toSen(amount) * factor);

/**
 * Splits `total` sen across `weights` so the parts always sum exactly to `total`
 * (largest-remainder method). Used for landed-cost and discount allocation.
 */
export function allocateSen(total: Sen, weights: number[]): Sen[] {
  const sumW = weights.reduce((a, w) => a + Math.max(0, w), 0);
  if (weights.length === 0) return [];
  if (sumW === 0) {
    const even = weights.map(() => 1);
    return allocateSen(total, even);
  }
  const raw = weights.map((w) => (total * Math.max(0, w)) / sumW);
  const floors = raw.map((r) => Math.floor(r));
  let remainder = total - floors.reduce((a, b) => a + b, 0);
  const order = raw.map((r, i) => ({ i, frac: r - Math.floor(r) })).sort((a, b) => b.frac - a.frac || a.i - b.i);
  for (let k = 0; remainder > 0; k = (k + 1) % order.length, remainder--) floors[order[k].i] += 1;
  return floors;
}

const fmt = new Intl.NumberFormat("en-MY", { style: "currency", currency: "MYR", minimumFractionDigits: 2 });
const fmtCompact = new Intl.NumberFormat("en-MY", { style: "currency", currency: "MYR", notation: "compact", maximumFractionDigits: 1 });
const fmtNum = new Intl.NumberFormat("en-MY");

/** Amounts that round to zero print as RM 0.00, never "-RM 0.00". */
const cents = (v: string | number | null | undefined) => {
  const n = toNumber(v);
  return Math.abs(n) < 0.005 ? 0 : n;
};
export const formatMYR = (v: string | number | null | undefined) => fmt.format(cents(v));
export const formatMYRCompact = (v: string | number | null | undefined) => fmtCompact.format(toNumber(v));
export const formatNumber = (v: number | string | null | undefined) => fmtNum.format(toNumber(v));
export const formatPct = (v: number | null | undefined, digits = 1) =>
  v === null || v === undefined || !Number.isFinite(v) ? "—" : `${(v * 100).toFixed(digits)}%`;

/** Safe ratio: returns null instead of Infinity/NaN when the denominator is zero. */
export const ratio = (num: number, den: number): number | null => (den === 0 ? null : num / den);

const fmt2 = new Intl.NumberFormat("en-MY", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
/** MYR as "RM 1,234.50"; any other currency as "USD 1,234.50". */
export const formatMoney = (v: string | number | null | undefined, currency = "MYR") => (currency === "MYR" ? formatMYR(v) : `${currency} ${fmt2.format(cents(v))}`);
