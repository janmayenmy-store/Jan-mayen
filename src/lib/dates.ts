/**
 * Business-calendar helpers. All reporting periods are calendar days in the business timezone
 * (Asia/Kuala_Lumpur by default), converted to UTC instants for queries.
 */
export const BUSINESS_TZ = process.env.BUSINESS_TIMEZONE || "Asia/Kuala_Lumpur";

export type Period = { start: string; end: string }; // inclusive local dates, YYYY-MM-DD
export type PeriodPreset = "today" | "yesterday" | "7d" | "30d" | "mtd" | "last_month" | "qtd" | "ytd" | "last_year" | "custom";

const dtf = new Intl.DateTimeFormat("en-CA", { timeZone: BUSINESS_TZ, year: "numeric", month: "2-digit", day: "2-digit" });

/** Local calendar date (YYYY-MM-DD) of an instant in the business timezone. */
export const localDate = (d: Date = new Date()): string => dtf.format(d);

function tzOffsetMinutes(at: Date): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: BUSINESS_TZ,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(at);
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value);
  const asUtc = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"), get("second"));
  return Math.round((asUtc - at.getTime()) / 60000);
}

/** UTC instant of local midnight at the start of `date`. */
export function startOfLocalDay(date: string): Date {
  const [y, m, d] = date.split("-").map(Number);
  const guess = new Date(Date.UTC(y, m - 1, d));
  return new Date(guess.getTime() - tzOffsetMinutes(guess) * 60000);
}

/** UTC instant bounds [from, to) for an inclusive local period. */
export function periodBounds(p: Period): { from: Date; to: Date } {
  return { from: startOfLocalDay(p.start), to: startOfLocalDay(addDays(p.end, 1)) };
}

export function addDays(date: string, days: number): string {
  const [y, m, d] = date.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + days));
  return t.toISOString().slice(0, 10);
}

export function daysBetween(a: string, b: string): number {
  const [y1, m1, d1] = a.split("-").map(Number);
  const [y2, m2, d2] = b.split("-").map(Number);
  return Math.round((Date.UTC(y2, m2 - 1, d2) - Date.UTC(y1, m1 - 1, d1)) / 86400000);
}

export const periodLength = (p: Period) => daysBetween(p.start, p.end) + 1;

const firstOfMonth = (date: string) => `${date.slice(0, 7)}-01`;
function lastOfMonth(date: string) {
  const [y, m] = date.split("-").map(Number);
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
}

export function presetPeriod(preset: PeriodPreset, today = localDate()): Period {
  switch (preset) {
    case "today":
      return { start: today, end: today };
    case "yesterday": {
      const y = addDays(today, -1);
      return { start: y, end: y };
    }
    case "7d":
      return { start: addDays(today, -6), end: today };
    case "30d":
      return { start: addDays(today, -29), end: today };
    case "mtd":
      return { start: firstOfMonth(today), end: today };
    case "last_month": {
      const lastDayPrev = addDays(firstOfMonth(today), -1);
      return { start: firstOfMonth(lastDayPrev), end: lastDayPrev };
    }
    case "qtd": {
      const [y, m] = today.split("-").map(Number);
      const qStartMonth = Math.floor((m - 1) / 3) * 3 + 1;
      return { start: `${y}-${String(qStartMonth).padStart(2, "0")}-01`, end: today };
    }
    case "ytd":
      return { start: `${today.slice(0, 4)}-01-01`, end: today };
    case "last_year": {
      const y = Number(today.slice(0, 4)) - 1;
      return { start: `${y}-01-01`, end: `${y}-12-31` };
    }
    default:
      return { start: firstOfMonth(today), end: today };
  }
}

/** The equally long period immediately before `p` (month-aligned periods compare with the previous month). */
export function previousPeriod(p: Period): Period {
  const isFullMonth = p.start === firstOfMonth(p.start) && p.end === lastOfMonth(p.start);
  if (isFullMonth) {
    const prevEnd = addDays(p.start, -1);
    return { start: firstOfMonth(prevEnd), end: prevEnd };
  }
  const len = periodLength(p);
  return { start: addDays(p.start, -len), end: addDays(p.start, -1) };
}

export function monthPeriod(year: number, month: number): Period {
  const start = `${year}-${String(month).padStart(2, "0")}-01`;
  return { start, end: lastOfMonth(start) };
}

export function weekPeriodEndingYesterday(today = localDate()): Period {
  // Monday–Sunday week that ended most recently
  const [y, m, d] = today.split("-").map(Number);
  const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay(); // 0=Sun
  const daysSinceMonday = (dow + 6) % 7;
  const thisMonday = addDays(today, -daysSinceMonday);
  return { start: addDays(thisMonday, -7), end: addDays(thisMonday, -1) };
}

export function parsePeriod(searchParams: Record<string, string | string[] | undefined>, fallback: PeriodPreset = "mtd"): Period & { preset: PeriodPreset } {
  const get = (k: string) => {
    const v = searchParams[k];
    return Array.isArray(v) ? v[0] : v;
  };
  const preset = (get("period") as PeriodPreset) || fallback;
  const start = get("from") ?? get("start");
  const end = get("to") ?? get("end");
  const valid = (s?: string) => !!s && /^\d{4}-\d{2}-\d{2}$/.test(s);
  if (preset === "custom" && valid(start) && valid(end) && start! <= end!) return { start: start!, end: end!, preset };
  return { ...presetPeriod(preset === "custom" ? fallback : preset), preset: preset === "custom" ? fallback : preset };
}

export const formatDate = (d: Date | string | null | undefined) => {
  if (!d) return "—";
  const date = typeof d === "string" ? (d.length === 10 ? new Date(`${d}T00:00:00Z`) : new Date(d)) : d;
  return new Intl.DateTimeFormat("en-MY", { timeZone: typeof d === "string" && d.length === 10 ? "UTC" : BUSINESS_TZ, day: "2-digit", month: "short", year: "numeric" }).format(date);
};

export const formatDateTime = (d: Date | string | null | undefined) =>
  d
    ? new Intl.DateTimeFormat("en-MY", { timeZone: BUSINESS_TZ, day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }).format(
        typeof d === "string" ? new Date(d) : d,
      )
    : "—";

export const formatPeriod = (p: Period) => (p.start === p.end ? formatDate(p.start) : `${formatDate(p.start)} – ${formatDate(p.end)}`);
