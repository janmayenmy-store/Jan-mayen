/**
 * Malaysian statutory payroll calculations: EPF (KWSP), SOCSO (PERKESO, Act 4), EIS (Act 800),
 * LINDUNG 24 Jam (non-occupational accident scheme), HRD Corp levy and Monthly Tax Deduction (PCB/MTD).
 *
 * Every rate, band, ceiling, relief and tax bracket comes from a `StatutoryRules` object that is stored
 * as an effective-dated, user-verifiable rule set — nothing statutory is hard-coded here. The functions
 * are pure (no database access) so they can be tested against published examples.
 *
 * All amounts inside the engine are in sen (integers) except where a formula needs fractions (MTD),
 * which is rounded at the points the LHDN specification rounds.
 */
import { z } from "zod";

/* ───────────── Rules ───────────── */

const pct = z.number().min(0).max(100);
const amount = z.number().min(0);

const bandedRow = z.object({ upTo: z.number().positive(), employer: amount, employee: amount });

export const RULES_SCHEMA = z.object({
  epf: z.object({
    /** Wage bands: up to `upTo` the contribution is worked out on the band's upper limit in steps of `step`; above the last band, on the exact wage. */
    bands: z.array(z.object({ upTo: z.number().positive(), step: z.number().positive() })).min(1),
    /** No contribution on wages at or below this amount. */
    noContributionUpTo: amount,
    /** Round each contribution up to the next ringgit. */
    roundUpToRinggit: z.boolean(),
    belowAge60: z.object({ employee: pct, employerLowWage: pct, employerHighWage: pct, lowWageUpTo: amount }),
    age60Citizen: z.object({ employee: pct, employer: pct }),
    age60PermanentResident: z.object({ employee: pct, employer: pct }),
    foreign: z.object({ employee: pct, employer: pct, minimumWageBase: amount }),
  }),
  socso: z.object({
    ceiling: amount,
    firstCategory: z.object({ employer: pct, employee: pct }),
    secondCategory: z.object({ employer: pct }),
    /** Contribution table: first row whose `upTo` is ≥ the wage; wages above the last row use the last row. */
    table: z.array(z.object({ upTo: z.number().positive(), employer1: amount, employee1: amount, employer2: amount })).min(1),
    tableOrigin: z.enum(["generated", "imported"]),
  }),
  eis: z.object({
    ceiling: amount,
    employer: pct,
    employee: pct,
    minAge: z.number().int().min(0),
    maxAge: z.number().int().min(0),
    table: z.array(bandedRow).min(1),
    tableOrigin: z.enum(["generated", "imported"]),
  }),
  lindung: z.object({
    enabled: z.boolean(),
    ceiling: amount,
    employee: pct,
    table: z.array(z.object({ upTo: z.number().positive(), employee: amount })).min(1),
    tableOrigin: z.enum(["generated", "imported"]),
  }),
  pcb: z.object({
    individualRelief: amount,
    spouseRelief: amount,
    disabledRelief: amount,
    disabledSpouseRelief: amount,
    childRelief: amount,
    epfReliefCap: amount,
    /** Chargeable-income brackets: M = from, R = rate (%), B = tax on M after rebates for categories 1 & 3 (b13) and category 2 (b2). */
    brackets: z.array(z.object({ from: amount, rate: pct, b13: z.number(), b2: z.number() })).min(1),
    nonResidentRate: pct,
    /** MTD below this amount is not deducted. */
    minimumDeduction: amount,
  }),
  minimumWage: amount,
});

export type StatutoryRules = z.infer<typeof RULES_SCHEMA>;

/* ───────────── Helpers ───────────── */

const EPS = 1e-7;
const sen = (rm: number) => Math.round(rm * 100);
const rm = (s: number) => s / 100;

/** Rounds up to the next multiple of `stepSen`. */
const ceilTo = (valueSen: number, stepSen: number) => Math.max(0, Math.ceil(valueSen / stepSen - EPS) * stepSen);

/**
 * Nearest 5 sen; an exact tie goes to the value ending in 5 sen. This reproduces every published
 * SOCSO/EIS/LINDUNG table figure we could check and is used only to generate starting tables,
 * which should be replaced with the official PERKESO tables.
 */
export function round5TieToFive(valueRm: number): number {
  const x = valueRm * 100;
  const lo = Math.floor(x / 5 + EPS) * 5;
  const hi = lo + 5;
  const dLo = x - lo;
  const dHi = hi - x;
  if (Math.abs(dLo - dHi) < 1e-6) return (lo % 10 === 5 ? lo : hi) / 100;
  return (dLo < dHi ? lo : hi) / 100;
}

/** Monthly bands used by the PERKESO contribution schedules (upper limits, RM). */
export function perkesoBandLimits(ceiling: number): number[] {
  const limits = [30, 50, 70, 100, 140, 200, 300];
  for (let v = 400; v <= ceiling; v += 100) limits.push(v);
  if (limits[limits.length - 1] !== ceiling) limits.push(ceiling);
  return limits;
}

/** Builds a contribution table from rates by applying the rate to each band's midpoint. Starting data only. */
export function generateBandTable(ceiling: number, rates: Record<string, number>): ({ upTo: number } & Record<string, number>)[] {
  const limits = perkesoBandLimits(ceiling);
  return limits.map((upTo, i) => {
    const lo = i === 0 ? 0 : limits[i - 1];
    const mid = (lo + upTo) / 2;
    const row: { upTo: number } & Record<string, number> = { upTo };
    for (const [k, r] of Object.entries(rates)) row[k] = round5TieToFive((mid * r) / 100);
    return row;
  });
}

function lookup<T extends { upTo: number }>(table: T[], wageRm: number): T {
  const sorted = [...table].sort((a, b) => a.upTo - b.upTo);
  return sorted.find((r) => wageRm <= r.upTo + EPS) ?? sorted[sorted.length - 1];
}

/** Age in completed years at a date. */
export function ageOn(dob: string, date: string): number {
  const [by, bm, bd] = dob.split("-").map(Number);
  const [y, m, d] = date.split("-").map(Number);
  let age = y - by;
  if (m < bm || (m === bm && d < bd)) age -= 1;
  return age;
}

/**
 * Age-based rates change from the month after the month the employee reaches the age.
 * Returns true when, for the wage month, the employee is treated as having reached `age`.
 */
export function reachedAgeForMonth(dob: string | null | undefined, age: number, year: number, month: number): boolean {
  if (!dob) return false;
  const [by, bm] = dob.split("-").map(Number);
  const reachY = by + age;
  return year > reachY || (year === reachY && month > bm);
}

/* ───────────── EPF ───────────── */

export type EpfProfile = {
  residency: "citizen" | "permanent_resident" | "foreign";
  age60: boolean;
  employeeRateOverride?: number | null;
  employerRateOverride?: number | null;
};

/** The wage the contribution is worked out on (band upper limit, or the exact wage above the last band), in sen. */
export function epfBasisSen(wageSen: number, rules: StatutoryRules["epf"]): number {
  if (wageSen <= sen(rules.noContributionUpTo)) return 0;
  const bands = [...rules.bands].sort((a, b) => a.upTo - b.upTo);
  for (const b of bands) if (wageSen <= sen(b.upTo)) return ceilTo(wageSen, sen(b.step));
  return wageSen;
}

export function epfRates(wageSen: number, p: EpfProfile, rules: StatutoryRules["epf"]): { employee: number; employer: number; basis: string } {
  let r: { employee: number; employer: number; basis: string };
  if (p.residency === "foreign") r = { employee: rules.foreign.employee, employer: rules.foreign.employer, basis: "Non-citizen rate" };
  else if (p.age60 && p.residency === "citizen") r = { ...rules.age60Citizen, basis: "Citizen aged 60 and above" };
  else if (p.age60) r = { ...rules.age60PermanentResident, basis: "Permanent resident aged 60 and above" };
  else
    r = {
      employee: rules.belowAge60.employee,
      employer: wageSen <= sen(rules.belowAge60.lowWageUpTo) ? rules.belowAge60.employerLowWage : rules.belowAge60.employerHighWage,
      basis: `Below 60, wages ${wageSen <= sen(rules.belowAge60.lowWageUpTo) ? "≤" : ">"} RM${rules.belowAge60.lowWageUpTo}`,
    };
  if (p.employeeRateOverride != null) r = { ...r, employee: p.employeeRateOverride, basis: `${r.basis}; employee elected ${p.employeeRateOverride}%` };
  if (p.employerRateOverride != null) r = { ...r, employer: p.employerRateOverride, basis: `${r.basis}; employer pays ${p.employerRateOverride}%` };
  return r;
}

export function epfContribution(wageSen: number, p: EpfProfile, rules: StatutoryRules["epf"]) {
  const effectiveWage = p.residency === "foreign" && wageSen > 0 ? Math.max(wageSen, sen(rules.foreign.minimumWageBase)) : wageSen;
  const basis = epfBasisSen(effectiveWage, rules);
  const rates = epfRates(effectiveWage, p, rules);
  const calc = (rate: number) => {
    const raw = (basis * rate) / 100;
    return rules.roundUpToRinggit ? ceilTo(raw, 100) : Math.round(raw);
  };
  return { employee: basis ? calc(rates.employee) : 0, employer: basis ? calc(rates.employer) : 0, basisSen: basis, rates };
}

/* ───────────── SOCSO / EIS / LINDUNG / HRD ───────────── */

export function socsoContribution(wageSen: number, category: "first" | "second" | "none", rules: StatutoryRules["socso"]) {
  if (wageSen <= 0 || category === "none") return { employee: 0, employer: 0, bandUpTo: null as number | null };
  const row = lookup(rules.table, rm(wageSen));
  return category === "first"
    ? { employee: sen(row.employee1), employer: sen(row.employer1), bandUpTo: row.upTo }
    : { employee: 0, employer: sen(row.employer2), bandUpTo: row.upTo };
}

export function eisContribution(wageSen: number, applies: boolean, rules: StatutoryRules["eis"]) {
  if (wageSen <= 0 || !applies) return { employee: 0, employer: 0, bandUpTo: null as number | null };
  const row = lookup(rules.table, rm(wageSen));
  return { employee: sen(row.employee), employer: sen(row.employer), bandUpTo: row.upTo };
}

export function lindungContribution(wageSen: number, applies: boolean, rules: StatutoryRules["lindung"]) {
  if (wageSen <= 0 || !applies || !rules.enabled) return { employee: 0, bandUpTo: null as number | null };
  const row = lookup(rules.table, rm(wageSen));
  return { employee: sen(row.employee), bandUpTo: row.upTo };
}

/** HRD Corp levy; the rate (1% or the optional 0.5%) comes from Settings → Payroll. */
export const hrdLevy = (wageSen: number, applies: boolean, ratePct: number) => (applies && wageSen > 0 ? Math.round((wageSen * ratePct) / 100) : 0);

/* ───────────── PCB / MTD (LHDN computerised calculation method) ───────────── */

export type PcbInput = {
  resident: boolean;
  category: 1 | 2 | 3;
  childUnits: number;
  disabled: boolean;
  spouseDisabled: boolean;
  /** 1–12: the wage month. n = 12 − month. */
  month: number;
  /** Y1: normal remuneration this month (RM). */
  normal: number;
  /** K1: employee EPF on normal remuneration this month (RM). */
  epfNormal: number;
  /** Yt: additional remuneration this month — bonus, arrears, commission paid irregularly (RM). */
  additional: number;
  /** Kt: employee EPF on additional remuneration (RM). */
  epfAdditional: number;
  /** LP1: other deductions claimed this month on Form TP1 (RM). */
  reliefsCurrent: number;
  zakatCurrent: number;
  /** Accumulated in previous months of the year, including a previous employer per Form TP3. */
  prevGross: number;
  prevEpf: number;
  prevPcb: number;
  prevZakat: number;
  prevReliefs: number;
};

export type PcbResult = {
  /** MTD before zakat, rounded up to 5 sen. */
  mtd: number;
  mtdNormal: number;
  mtdAdditional: number;
  /** Net MTD to deduct after offsetting this month's zakat (RM). */
  net: number;
  trace: Record<string, number | string>;
};

const roundUp5 = (v: number) => Math.ceil(v * 20 - EPS) / 20;

function bracketFor(p: number, rules: StatutoryRules["pcb"]) {
  const sorted = [...rules.brackets].sort((a, b) => a.from - b.from);
  let hit = sorted[0];
  for (const b of sorted) if (p > b.from) hit = b;
  return hit;
}

function annualTax(p: number, category: 1 | 2 | 3, rules: StatutoryRules["pcb"]) {
  const b = bracketFor(p, rules);
  const B = category === 2 ? b.b2 : b.b13;
  return { tax: (p - b.from) * (b.rate / 100) + B, M: b.from, R: b.rate, B };
}

export function computePcb(input: PcbInput, rules: StatutoryRules["pcb"]): PcbResult {
  const n = 12 - input.month;
  if (!input.resident) {
    const mtd = roundUp5(((input.normal + input.additional) * rules.nonResidentRate) / 100);
    return { mtd, mtdNormal: mtd, mtdAdditional: 0, net: mtd, trace: { method: `Non-resident flat rate ${rules.nonResidentRate}%`, taxable: input.normal + input.additional } };
  }
  const cap = rules.epfReliefCap;
  const K = Math.min(input.prevEpf, cap);
  const K1 = Math.max(0, Math.min(input.epfNormal, cap - K));
  const reliefs =
    rules.individualRelief +
    (input.category === 2 ? rules.spouseRelief : 0) +
    (input.disabled ? rules.disabledRelief : 0) +
    (input.category === 2 && input.spouseDisabled ? rules.disabledSpouseRelief : 0) +
    (input.category === 1 ? 0 : rules.childRelief * input.childUnits) +
    input.prevReliefs +
    input.reliefsCurrent;
  const Y1 = Math.max(0, input.normal);
  const Z = input.prevZakat;
  const X = input.prevPcb;

  // Step 1: normal remuneration (no additional remuneration in the month).
  const K2a = n > 0 ? Math.max(0, Math.min(K1, (cap - (K + K1)) / n)) : 0;
  const Pa = input.prevGross - K + (Y1 - K1) + (Y1 - K2a) * n - reliefs;
  const ta = annualTax(Pa, input.category, rules);
  const mtdNormalRaw = Math.max(0, (ta.tax - (Z + X)) / (n + 1));

  // Step 2: with additional remuneration — MTD on it is the extra annual tax it causes.
  let mtdAdditionalRaw = 0;
  let Pb = Pa;
  let Kt = 0;
  let tb = ta;
  if (input.additional > 0) {
    Kt = Math.max(0, Math.min(input.epfAdditional, cap - K - K1));
    const K2b = n > 0 ? Math.max(0, Math.min(K1, (cap - (K + K1 + Kt)) / n)) : 0;
    Pb = input.prevGross - K + (Y1 - K1) + (Y1 - K2b) * n + (input.additional - Kt) - reliefs;
    tb = annualTax(Pb, input.category, rules);
    mtdAdditionalRaw = Math.max(0, tb.tax - (Z + X) - mtdNormalRaw * (n + 1));
  }

  const mtdNormal = roundUp5(mtdNormalRaw);
  const mtdAdditional = roundUp5(mtdAdditionalRaw);
  let mtd = mtdNormal + mtdAdditional;
  const belowMinimum = mtd > 0 && mtd < rules.minimumDeduction;
  if (belowMinimum) mtd = 0;
  const net = Math.max(0, Math.round((mtd - input.zakatCurrent) * 100) / 100);
  return {
    mtd,
    mtdNormal: belowMinimum ? 0 : mtdNormal,
    mtdAdditional: belowMinimum ? 0 : mtdAdditional,
    net,
    trace: {
      method: "LHDN computerised calculation: MTD = [(P − M) × R + B − (Z + X)] / (n + 1)",
      n,
      "ΣY (previous gross)": input.prevGross,
      "K (previous EPF, capped)": K,
      Y1,
      K1,
      "K2 (estimated future EPF)": Math.round(K2a * 100) / 100,
      Yt: input.additional,
      Kt,
      "Reliefs (D+S+Du+Su+QC+LP)": reliefs,
      P: Math.round(Pb * 100) / 100,
      M: tb.M,
      "R (%)": tb.R,
      B: tb.B,
      "Annual tax": Math.round(tb.tax * 100) / 100,
      "Z (previous zakat)": Z,
      "X (previous MTD)": X,
      "MTD normal": mtdNormal,
      "MTD additional": mtdAdditional,
      ...(belowMinimum ? { note: `MTD below RM${rules.minimumDeduction} is not deducted` } : {}),
      "Zakat this month": input.zakatCurrent,
      "Net MTD": net,
    },
  };
}

/* ───────────── One employee's month ───────────── */

export type PayLine = {
  kind: "earning" | "deduction" | "relief";
  amount: number; // RM, may be negative for an earning reduction (unpaid leave)
  epf: boolean;
  socso: boolean;
  eis: boolean;
  hrd: boolean;
  pcb: "normal" | "additional" | "exempt";
  /** Reimbursements are paid with salary but are not remuneration. */
  reimbursement?: boolean;
};

export type EmployeeStatutoryProfile = {
  residency: "citizen" | "permanent_resident" | "foreign";
  dateOfBirth: string | null;
  epfEnabled: boolean;
  epfEmployeeRate: number | null;
  epfEmployerRate: number | null;
  socsoEnabled: boolean;
  socsoCategory: "auto" | "first" | "second";
  eisEnabled: boolean;
  lindungEnabled: boolean;
  hrdEnabled: boolean;
  pcbEnabled: boolean;
  taxResident: boolean;
  pcbCategory: 1 | 2 | 3;
  childReliefUnits: number;
  disabled: boolean;
  spouseDisabled: boolean;
  zakatMonthly: number;
};

export type YearToDate = { gross: number; epf: number; pcb: number; zakat: number; reliefs: number };

export type ItemResult = {
  grossPay: number;
  reimbursements: number;
  epfWage: number;
  socsoWage: number;
  eisWage: number;
  hrdWage: number;
  epfEmployee: number;
  epfEmployer: number;
  epfOnAdditional: number;
  socsoEmployee: number;
  socsoEmployer: number;
  eisEmployee: number;
  eisEmployer: number;
  lindungEmployee: number;
  hrdLevy: number;
  grossNormal: number;
  grossAdditional: number;
  reliefs: number;
  pcb: number;
  pcbAdditional: number;
  zakat: number;
  otherDeductions: number;
  totalDeductions: number;
  netPay: number;
  employerCost: number;
  trace: Record<string, unknown>;
  warnings: string[];
};

const sumSen = (lines: PayLine[], pred: (l: PayLine) => boolean) => lines.filter(pred).reduce((a, l) => a + sen(l.amount), 0);

export function computeItem(args: {
  year: number;
  month: number;
  lines: PayLine[];
  profile: EmployeeStatutoryProfile;
  ytd: YearToDate;
  rules: StatutoryRules;
  hrd: { registered: boolean; rate: number };
  pcbOverride?: number | null;
}): ItemResult {
  const { year, month, lines, profile: p, ytd, rules } = args;
  const warnings: string[] = [];
  const earn = lines.filter((l) => l.kind === "earning" && !l.reimbursement);
  const grossPay = sumSen(earn, () => true);
  const reimbursements = sumSen(lines, (l) => l.kind === "earning" && !!l.reimbursement);
  const otherDeductions = sumSen(lines, (l) => l.kind === "deduction");
  const reliefs = sumSen(lines, (l) => l.kind === "relief");

  const clamp = (v: number) => Math.max(0, v);
  const epfWage = clamp(sumSen(earn, (l) => l.epf));
  const epfWageNormal = clamp(sumSen(earn, (l) => l.epf && l.pcb !== "additional"));
  const socsoWage = clamp(sumSen(earn, (l) => l.socso));
  const eisWage = clamp(sumSen(earn, (l) => l.eis));
  const hrdWage = clamp(sumSen(earn, (l) => l.hrd));
  const grossNormal = clamp(sumSen(earn, (l) => l.pcb === "normal"));
  const grossAdditional = clamp(sumSen(earn, (l) => l.pcb === "additional"));

  const age60 = reachedAgeForMonth(p.dateOfBirth, 60, year, month);
  if (!p.dateOfBirth) warnings.push("Date of birth missing: age-based EPF, SOCSO and EIS rules assume the employee is under 60.");

  // EPF
  let epf = { employee: 0, employer: 0, basisSen: 0, rates: { employee: 0, employer: 0, basis: "Not contributing" } };
  let epfNormalEmployee = 0;
  if (p.epfEnabled) {
    const ep: EpfProfile = { residency: p.residency, age60, employeeRateOverride: p.epfEmployeeRate, employerRateOverride: p.epfEmployerRate };
    epf = epfContribution(epfWage, ep, rules.epf);
    epfNormalEmployee = Math.min(epf.employee, epfContribution(epfWageNormal, ep, rules.epf).employee);
  }
  const epfOnAdditional = epf.employee - epfNormalEmployee;

  // SOCSO
  let socsoCat: "first" | "second" | "none" = "none";
  if (p.socsoEnabled) {
    if (p.socsoCategory === "first" || p.socsoCategory === "second") socsoCat = p.socsoCategory;
    else socsoCat = p.residency === "foreign" || age60 ? "second" : "first";
  }
  const socso = socsoContribution(socsoWage, socsoCat, rules.socso);

  // EIS
  const monthStart = `${year}-${String(month).padStart(2, "0")}-01`;
  const eisAge = p.dateOfBirth ? !reachedAgeForMonth(p.dateOfBirth, rules.eis.maxAge, year, month) && ageOn(p.dateOfBirth, monthStart) >= rules.eis.minAge : true;
  const eisApplies = p.eisEnabled && p.residency !== "foreign" && eisAge;
  const eis = eisContribution(eisWage, eisApplies, rules.eis);

  const lindung = lindungContribution(socsoWage, p.lindungEnabled, rules.lindung);
  const hrd = hrdLevy(hrdWage, args.hrd.registered && p.hrdEnabled, args.hrd.rate);

  // Zakat (deducted only when there is pay to deduct it from)
  const zakat = grossPay > 0 ? sen(p.zakatMonthly) : 0;

  // PCB / MTD
  let pcbNet = 0;
  let pcbAdditional = 0;
  let pcbTrace: Record<string, number | string> = { method: "Not deducted (MTD disabled for this employee)" };
  if (args.pcbOverride != null) {
    pcbNet = sen(args.pcbOverride);
    pcbTrace = { method: "Manual MTD figure entered (overrides the computed amount)", "Net MTD": args.pcbOverride };
  } else if (p.pcbEnabled) {
    const r = computePcb(
      {
        resident: p.taxResident,
        category: p.pcbCategory,
        childUnits: p.childReliefUnits,
        disabled: p.disabled,
        spouseDisabled: p.spouseDisabled,
        month,
        normal: rm(grossNormal),
        epfNormal: rm(epfNormalEmployee),
        additional: rm(grossAdditional),
        epfAdditional: rm(epfOnAdditional),
        reliefsCurrent: rm(reliefs),
        zakatCurrent: rm(zakat),
        prevGross: ytd.gross,
        prevEpf: ytd.epf,
        prevPcb: ytd.pcb,
        prevZakat: ytd.zakat,
        prevReliefs: ytd.reliefs,
      },
      rules.pcb,
    );
    pcbNet = sen(r.net);
    pcbAdditional = Math.min(pcbNet, sen(r.mtdAdditional));
    pcbTrace = r.trace;
  }

  const totalDeductions = epf.employee + socso.employee + eis.employee + lindung.employee + pcbNet + zakat + otherDeductions;
  const netPay = grossPay - totalDeductions + reimbursements;
  const employerCost = grossPay + epf.employer + socso.employer + eis.employer + hrd;
  if (netPay < 0) warnings.push("Net pay is negative: reduce deductions or move them to a later month.");

  return {
    grossPay: rm(grossPay),
    reimbursements: rm(reimbursements),
    epfWage: rm(epfWage),
    socsoWage: rm(socsoWage),
    eisWage: rm(eisWage),
    hrdWage: rm(hrdWage),
    epfEmployee: rm(epf.employee),
    epfEmployer: rm(epf.employer),
    epfOnAdditional: rm(epfOnAdditional),
    socsoEmployee: rm(socso.employee),
    socsoEmployer: rm(socso.employer),
    eisEmployee: rm(eis.employee),
    eisEmployer: rm(eis.employer),
    lindungEmployee: rm(lindung.employee),
    hrdLevy: rm(hrd),
    grossNormal: rm(grossNormal),
    grossAdditional: rm(grossAdditional),
    reliefs: rm(reliefs),
    pcb: rm(pcbNet),
    pcbAdditional: rm(pcbAdditional),
    zakat: rm(zakat),
    otherDeductions: rm(otherDeductions),
    totalDeductions: rm(totalDeductions),
    netPay: rm(netPay),
    employerCost: rm(employerCost),
    warnings,
    trace: {
      epf: p.epfEnabled
        ? { wage: rm(epfWage), "contribution basis": rm(epf.basisSen), rates: epf.rates, employee: rm(epf.employee), employer: rm(epf.employer), "employee EPF on additional pay": rm(epfOnAdditional) }
        : "Not contributing",
      socso: { wage: rm(socsoWage), category: socsoCat, "table band up to": socso.bandUpTo, employee: rm(socso.employee), employer: rm(socso.employer) },
      eis: eisApplies ? { wage: rm(eisWage), "table band up to": eis.bandUpTo, employee: rm(eis.employee), employer: rm(eis.employer) } : "Not applicable (disabled, non-citizen or outside the age range)",
      lindung: rules.lindung.enabled && p.lindungEnabled ? { wage: rm(socsoWage), "table band up to": lindung.bandUpTo, employee: rm(lindung.employee) } : "Not applicable",
      hrd: args.hrd.registered && p.hrdEnabled ? { wage: rm(hrdWage), rate: args.hrd.rate, levy: rm(hrd) } : "Not applicable",
      pcb: pcbTrace,
    },
  };
}

/* ───────────── Leave & proration helpers ───────────── */

export const daysInMonth = (year: number, month: number) => new Date(Date.UTC(year, month, 0)).getUTCDate();

/** Days of the month the employee was employed (hire and termination dates inclusive). */
export function employedDaysInMonth(year: number, month: number, hireDate: string, terminationDate: string | null): number {
  const dim = daysInMonth(year, month);
  const first = `${year}-${String(month).padStart(2, "0")}-01`;
  const last = `${year}-${String(month).padStart(2, "0")}-${String(dim).padStart(2, "0")}`;
  const from = hireDate > first ? hireDate : first;
  const to = terminationDate && terminationDate < last ? terminationDate : last;
  if (to < from) return 0;
  return Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000) + 1;
}

/** Counts leave days between two dates (inclusive) on working days that are not public holidays. */
export function countLeaveDays(start: string, end: string, opts: { workDays: number[]; holidays: Set<string>; calendarDays?: boolean; halfDay?: boolean }): number {
  if (end < start) return 0;
  if (opts.halfDay) return start === end ? 0.5 : NaN;
  let n = 0;
  for (let t = Date.parse(start); t <= Date.parse(end); t += 86_400_000) {
    const d = new Date(t);
    const iso = d.toISOString().slice(0, 10);
    if (opts.calendarDays) {
      n += 1;
      continue;
    }
    if (!opts.workDays.includes(d.getUTCDay())) continue;
    if (opts.holidays.has(iso)) continue;
    n += 1;
  }
  return n;
}

/** Entitlement for a leave year from service bands, pro-rated by months of service in the year when requested. */
/** Whole months from `from` to `to` (both inclusive): 2026-09-16 → 2026-12-31 is 3 (16 Sep–15 Dec); 1 Jan → 31 Dec is 12. */
export function completedMonths(from: string, to: string): number {
  if (to < from) return 0;
  const [fy, fm, fd] = from.split("-").map(Number);
  const dayAfterEnd = new Date(Date.parse(to) + 86_400_000).toISOString().slice(0, 10);
  let n = 0;
  for (;;) {
    const y = fy + Math.floor((fm - 1 + n + 1) / 12);
    const m = ((fm - 1 + n + 1) % 12) + 1;
    // When the start day does not exist in that month (31 Jan → "31 Feb"), the month completes at month end.
    const next =
      fd <= daysInMonth(y, m)
        ? `${y}-${String(m).padStart(2, "0")}-${String(fd).padStart(2, "0")}`
        : m === 12
          ? `${y + 1}-01-01`
          : `${y}-${String(m + 1).padStart(2, "0")}-01`;
    if (next > dayAfterEnd) return n;
    n += 1;
  }
}

export function leaveEntitlement(args: {
  bands: { minYears: number; days: number }[] | null;
  prorate: boolean;
  year: number;
  hireDate: string;
  terminationDate: string | null;
}): number | null {
  if (!args.bands || !args.bands.length) return null;
  const yearEnd = `${args.year}-12-31`;
  if (args.hireDate > yearEnd) return 0;
  // Completed years of service by the end of the leave year (or the last day of employment).
  const serviceEnd = args.terminationDate && args.terminationDate < yearEnd ? args.terminationDate : yearEnd;
  const service = Math.max(0, ageOn(args.hireDate, serviceEnd));
  const band = [...args.bands].sort((a, b) => a.minYears - b.minYears).filter((b) => service >= b.minYears).pop() ?? args.bands[0];
  if (!args.prorate) return band.days;
  const yStart = `${args.year}-01-01`;
  const from = args.hireDate > yStart ? args.hireDate : yStart;
  const to = args.terminationDate && args.terminationDate < yearEnd ? args.terminationDate : yearEnd;
  if (to < from) return 0;
  // In proportion to completed months of service in the year (Employment Act 1955, s.60E(1A)).
  const months = completedMonths(from, to);
  // A fraction of less than half a day is disregarded; half a day or more counts as a day.
  return Math.min(band.days, Math.floor((band.days * Math.min(12, months)) / 12 + 0.5));
}
