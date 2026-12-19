import { describe, expect, it } from "vitest";
import { defaultRules } from "@/lib/services/payroll/default-rules";
import {
  computeItem,
  computePcb,
  countLeaveDays,
  eisContribution,
  employedDaysInMonth,
  epfContribution,
  completedMonths,
  leaveEntitlement,
  lindungContribution,
  reachedAgeForMonth,
  round5TieToFive,
  socsoContribution,
  type EmployeeStatutoryProfile,
  type PcbInput,
} from "@/lib/services/payroll/statutory";

const rules = defaultRules();
const RM = (v: number) => Math.round(v * 100); // sen

const citizen = { residency: "citizen" as const, age60: false };

describe("EPF (banded, rounded up to the ringgit)", () => {
  it("reproduces the KWSP worked example for RM3,250", () => {
    const r = epfContribution(RM(3250), citizen, rules.epf);
    expect(r.basisSen).toBe(RM(3260));
    expect(r.employee).toBe(RM(359));
    expect(r.employer).toBe(RM(424));
  });
  it("uses 13% up to RM5,000 and 12% above", () => {
    expect(epfContribution(RM(5000), citizen, rules.epf)).toMatchObject({ employee: RM(550), employer: RM(650) });
    expect(epfContribution(RM(5000.01), citizen, rules.epf)).toMatchObject({ basisSen: RM(5100), employee: RM(561), employer: RM(612) });
  });
  it("uses the exact wage above RM20,000", () => {
    expect(epfContribution(RM(25000), citizen, rules.epf)).toMatchObject({ employee: RM(2750), employer: RM(3000) });
  });
  it("non-citizen: 2% + 2% (RM1,751 → RM36 each)", () => {
    expect(epfContribution(RM(1751), { residency: "foreign", age60: false }, rules.epf)).toMatchObject({ employee: RM(36), employer: RM(36) });
  });
  it("citizen aged 60+: employer 4% only", () => {
    expect(epfContribution(RM(3250), { residency: "citizen", age60: true }, rules.epf)).toMatchObject({ employee: 0, employer: RM(131) });
  });
  it("honours an elected higher employee rate", () => {
    expect(epfContribution(RM(3250), { ...citizen, employeeRateOverride: 13 }, rules.epf).employee).toBe(RM(424));
  });
  it("no contribution on wages of RM10 or less", () => {
    expect(epfContribution(RM(10), citizen, rules.epf)).toMatchObject({ employee: 0, employer: 0 });
  });
});

describe("PERKESO tables (generated from rates; must match published figures)", () => {
  it("rounds to 5 sen with ties to the value ending in 5", () => {
    expect(round5TieToFive(18.375)).toBe(18.35);
    expect(round5TieToFive(20.125)).toBe(20.15);
    expect(round5TieToFive(1.4875)).toBe(1.5);
  });
  it("SOCSO first category", () => {
    expect(socsoContribution(RM(1050), "first", rules.socso)).toMatchObject({ employer: RM(18.35), employee: RM(5.25) });
    expect(socsoContribution(RM(1150), "first", rules.socso)).toMatchObject({ employer: RM(20.15), employee: RM(5.75) });
    expect(socsoContribution(RM(3050), "first", rules.socso)).toMatchObject({ employer: RM(53.35), employee: RM(15.25) });
  });
  it("SOCSO caps at the RM6,000 ceiling", () => {
    expect(socsoContribution(RM(9000), "first", rules.socso)).toMatchObject({ employer: RM(104.15), employee: RM(29.75) });
  });
  it("SOCSO second category is employer-only", () => {
    const r = socsoContribution(RM(3050), "second", rules.socso);
    expect(r.employee).toBe(0);
    expect(r.employer).toBeGreaterThan(0);
  });
  it("EIS 0.2% + 0.2%", () => {
    expect(eisContribution(RM(3050), true, rules.eis)).toMatchObject({ employer: RM(6.1), employee: RM(6.1) });
    expect(eisContribution(RM(8000), true, rules.eis)).toMatchObject({ employer: RM(11.9), employee: RM(11.9) });
    expect(eisContribution(RM(3050), false, rules.eis)).toMatchObject({ employer: 0, employee: 0 });
  });
  it("LINDUNG 24 Jam employee 0.75%", () => {
    expect(lindungContribution(RM(3050), true, rules.lindung).employee).toBe(RM(22.85));
    expect(lindungContribution(RM(8000), true, rules.lindung).employee).toBe(RM(44.65));
    expect(lindungContribution(RM(3050), true, { ...rules.lindung, enabled: false }).employee).toBe(0);
  });
});

const pcbBase: PcbInput = {
  resident: true,
  category: 1,
  childUnits: 0,
  disabled: false,
  spouseDisabled: false,
  month: 1,
  normal: 5000,
  epfNormal: 550,
  additional: 0,
  epfAdditional: 0,
  reliefsCurrent: 0,
  zakatCurrent: 0,
  prevGross: 0,
  prevEpf: 0,
  prevPcb: 0,
  prevZakat: 0,
  prevReliefs: 0,
};

describe("PCB / MTD (computerised calculation)", () => {
  it("single, RM5,000 in January → P = 47,000, MTD RM110.00", () => {
    const r = computePcb(pcbBase, rules.pcb);
    expect(r.trace.P).toBe(47000);
    expect(r.net).toBe(110);
  });
  it("rounds up to 5 sen (RM4,000 → RM16.70)", () => {
    expect(computePcb({ ...pcbBase, normal: 4000, epfNormal: 440 }, rules.pcb).net).toBe(16.7);
  });
  it("no MTD below the tax threshold", () => {
    expect(computePcb({ ...pcbBase, normal: 3000, epfNormal: 330 }, rules.pcb).net).toBe(0);
  });
  it("category 2 with two children (spouse and child relief)", () => {
    expect(computePcb({ ...pcbBase, category: 2, childUnits: 2 }, rules.pcb).net).toBe(70);
  });
  it("zakat offsets MTD", () => {
    expect(computePcb({ ...pcbBase, zakatCurrent: 50 }, rules.pcb).net).toBe(60);
  });
  it("bonus in December is taxed as the extra annual tax it causes", () => {
    const r = computePcb({ ...pcbBase, month: 12, prevGross: 55000, prevEpf: 6050, prevPcb: 1210, additional: 10000, epfAdditional: 1100 }, rules.pcb);
    expect(r.mtdNormal).toBe(110);
    expect(r.mtdAdditional).toBe(950);
    expect(r.net).toBe(1060);
  });
  it("non-resident flat 30%", () => {
    expect(computePcb({ ...pcbBase, resident: false }, rules.pcb).net).toBe(1500);
  });
});

const profile: EmployeeStatutoryProfile = {
  residency: "citizen",
  dateOfBirth: "1990-05-10",
  epfEnabled: true,
  epfEmployeeRate: null,
  epfEmployerRate: null,
  socsoEnabled: true,
  socsoCategory: "auto",
  eisEnabled: true,
  lindungEnabled: true,
  hrdEnabled: true,
  pcbEnabled: true,
  taxResident: true,
  pcbCategory: 1,
  childReliefUnits: 0,
  disabled: false,
  spouseDisabled: false,
  zakatMonthly: 0,
};
const basic = (amount: number) => ({ kind: "earning" as const, amount, epf: true, socso: true, eis: true, hrd: true, pcb: "normal" as const });
const zeroYtd = { gross: 0, epf: 0, pcb: 0, zakat: 0, reliefs: 0 };

describe("one employee's month", () => {
  it("adds up: net = gross − employee deductions + reimbursements", () => {
    const r = computeItem({
      year: 2026,
      month: 1,
      lines: [basic(5000), { kind: "earning", amount: 120, epf: false, socso: false, eis: false, hrd: false, pcb: "exempt", reimbursement: true }, { kind: "deduction", amount: 100, epf: false, socso: false, eis: false, hrd: false, pcb: "normal" }],
      profile,
      ytd: zeroYtd,
      rules,
      hrd: { registered: true, rate: 1 },
    });
    expect(r.grossPay).toBe(5000);
    expect(r.epfEmployee).toBe(550);
    expect(r.epfEmployer).toBe(650);
    expect(r.pcb).toBe(110);
    expect(r.hrdLevy).toBe(50);
    expect(r.totalDeductions).toBeCloseTo(r.epfEmployee + r.socsoEmployee + r.eisEmployee + r.lindungEmployee + r.pcb + 100, 6);
    expect(r.netPay).toBeCloseTo(5000 - r.totalDeductions + 120, 6);
    expect(r.employerCost).toBeCloseTo(5000 + r.epfEmployer + r.socsoEmployer + r.eisEmployer + 50, 6);
  });
  it("overtime is excluded from EPF wages but included for SOCSO", () => {
    const r = computeItem({ year: 2026, month: 3, lines: [basic(3000), { ...basic(250), epf: false, hrd: false }], profile, ytd: zeroYtd, rules, hrd: { registered: false, rate: 1 } });
    expect(r.epfWage).toBe(3000);
    expect(r.socsoWage).toBe(3250);
    expect(r.hrdLevy).toBe(0);
  });
  it("switches to 60+ rules from the month after the 60th birthday", () => {
    const old = { ...profile, dateOfBirth: "1966-03-15" };
    const march = computeItem({ year: 2026, month: 3, lines: [basic(3250)], profile: old, ytd: zeroYtd, rules, hrd: { registered: false, rate: 1 } });
    const april = computeItem({ year: 2026, month: 4, lines: [basic(3250)], profile: old, ytd: zeroYtd, rules, hrd: { registered: false, rate: 1 } });
    expect(march.epfEmployee).toBe(359);
    expect(april.epfEmployee).toBe(0);
    expect(april.epfEmployer).toBe(131);
    expect(april.socsoEmployee).toBe(0);
    expect(april.eisEmployee).toBe(0);
  });
  it("foreign worker: EPF 2%, SOCSO employer-only, no EIS", () => {
    const r = computeItem({ year: 2026, month: 6, lines: [basic(1751)], profile: { ...profile, residency: "foreign", eisEnabled: false }, ytd: zeroYtd, rules, hrd: { registered: false, rate: 1 } });
    expect(r.epfEmployee).toBe(36);
    expect(r.socsoEmployee).toBe(0);
    expect(r.socsoEmployer).toBeGreaterThan(0);
    expect(r.eisEmployee).toBe(0);
  });
  it("uses a manual MTD figure when given", () => {
    const r = computeItem({ year: 2026, month: 1, lines: [basic(5000)], profile, ytd: zeroYtd, rules, hrd: { registered: false, rate: 1 }, pcbOverride: 123.45 });
    expect(r.pcb).toBe(123.45);
  });
  it("warns when the date of birth is missing", () => {
    const r = computeItem({ year: 2026, month: 1, lines: [basic(5000)], profile: { ...profile, dateOfBirth: null }, ytd: zeroYtd, rules, hrd: { registered: false, rate: 1 } });
    expect(r.warnings.join(" ")).toMatch(/Date of birth/);
  });
});

describe("leave and proration helpers", () => {
  it("counts working days, skipping weekends and public holidays", () => {
    // Mon 2026-08-31 is a public holiday in this test; 2026-08-31..2026-09-04 → 4 working days.
    expect(countLeaveDays("2026-08-31", "2026-09-06", { workDays: [1, 2, 3, 4, 5], holidays: new Set(["2026-08-31"]) })).toBe(4);
    expect(countLeaveDays("2026-09-01", "2026-09-01", { workDays: [1, 2, 3, 4, 5], holidays: new Set(), halfDay: true })).toBe(0.5);
    expect(countLeaveDays("2026-09-01", "2026-09-07", { workDays: [1, 2, 3, 4, 5], holidays: new Set(), calendarDays: true })).toBe(7);
  });
  it("pro-rates annual leave in the joining year (half a day or more counts as a day)", () => {
    const bands = [{ minYears: 0, days: 8 }, { minYears: 2, days: 12 }, { minYears: 5, days: 16 }];
    // Completed months of service: 15 Jul–14 Dec = 5 → 8 × 5/12 = 3.33 → 3.
    expect(leaveEntitlement({ bands, prorate: true, year: 2026, hireDate: "2026-07-15", terminationDate: null })).toBe(3);
    // 10 Apr–9 Dec = 8 → 5.33 → 5; 16 Sep–15 Dec = 3 → 2; joining on the 1st counts the whole month: 1 Jul → 6 → 4.
    expect(leaveEntitlement({ bands, prorate: true, year: 2026, hireDate: "2026-04-10", terminationDate: null })).toBe(5);
    expect(leaveEntitlement({ bands, prorate: true, year: 2026, hireDate: "2026-09-16", terminationDate: null })).toBe(2);
    expect(leaveEntitlement({ bands, prorate: true, year: 2026, hireDate: "2026-07-01", terminationDate: null })).toBe(4);
    // Leaving on 10 Sep after 6 years: 1 Jan–31 Aug = 8 completed months of the 16-day band → 10.67 → 11.
    expect(leaveEntitlement({ bands, prorate: true, year: 2026, hireDate: "2020-01-01", terminationDate: "2026-09-10" })).toBe(11);
    expect(leaveEntitlement({ bands, prorate: true, year: 2026, hireDate: "2020-01-01", terminationDate: null })).toBe(16);
    expect(leaveEntitlement({ bands, prorate: false, year: 2026, hireDate: "2026-07-15", terminationDate: null })).toBe(8);
  });
  it("completed months of service", () => {
    expect(completedMonths("2026-01-01", "2026-12-31")).toBe(12);
    expect(completedMonths("2026-09-16", "2026-12-31")).toBe(3);
    expect(completedMonths("2026-09-16", "2026-12-15")).toBe(3);
    expect(completedMonths("2026-09-16", "2026-12-14")).toBe(2);
    expect(completedMonths("2026-01-31", "2026-02-27")).toBe(0);
    expect(completedMonths("2026-01-31", "2026-02-28")).toBe(1);
    expect(completedMonths("2026-12-10", "2026-12-01")).toBe(0);
  });
  it("employed days in a part month", () => {
    expect(employedDaysInMonth(2026, 9, "2026-09-16", null)).toBe(15);
    expect(employedDaysInMonth(2026, 9, "2025-01-01", "2026-09-10")).toBe(10);
    expect(employedDaysInMonth(2026, 9, "2026-10-01", null)).toBe(0);
  });
  it("age rules apply from the month after the birthday month", () => {
    expect(reachedAgeForMonth("1966-03-15", 60, 2026, 3)).toBe(false);
    expect(reachedAgeForMonth("1966-03-15", 60, 2026, 4)).toBe(true);
    expect(reachedAgeForMonth(null, 60, 2026, 4)).toBe(false);
  });
});
