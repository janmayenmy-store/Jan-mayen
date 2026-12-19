/**
 * Starting statutory rule set, seeded as a DRAFT that must be verified before any payroll run can be
 * approved. The official KWSP, PERKESO and LHDN sites could not be reached from the build environment,
 * so these values were compiled from secondary sources and cross-checked against published worked
 * examples (see SOURCES). The SOCSO, EIS and LINDUNG tables are generated from the rates and are marked
 * as such: replace them with the official PERKESO schedules (Settings → Payroll → import table).
 */
import { generateBandTable, type StatutoryRules } from "./statutory";

const SOCSO_CEILING = 6000;

export function defaultRules(): StatutoryRules {
  const socso = generateBandTable(SOCSO_CEILING, { employer1: 1.75, employee1: 0.5, employer2: 1.25 }) as StatutoryRules["socso"]["table"];
  const eis = generateBandTable(SOCSO_CEILING, { employer: 0.2, employee: 0.2 }) as StatutoryRules["eis"]["table"];
  const lindung = generateBandTable(SOCSO_CEILING, { employee: 0.75 }) as StatutoryRules["lindung"]["table"];
  return {
    epf: {
      bands: [
        { upTo: 5000, step: 20 },
        { upTo: 20000, step: 100 },
      ],
      noContributionUpTo: 10,
      roundUpToRinggit: true,
      belowAge60: { employee: 11, employerLowWage: 13, employerHighWage: 12, lowWageUpTo: 5000 },
      age60Citizen: { employee: 0, employer: 4 },
      age60PermanentResident: { employee: 5.5, employer: 6.5 },
      foreign: { employee: 2, employer: 2, minimumWageBase: 1700 },
    },
    socso: {
      ceiling: SOCSO_CEILING,
      firstCategory: { employer: 1.75, employee: 0.5 },
      secondCategory: { employer: 1.25 },
      table: socso,
      tableOrigin: "generated",
    },
    eis: { ceiling: SOCSO_CEILING, employer: 0.2, employee: 0.2, minAge: 18, maxAge: 60, table: eis, tableOrigin: "generated" },
    lindung: { enabled: true, ceiling: SOCSO_CEILING, employee: 0.75, table: lindung, tableOrigin: "generated" },
    pcb: {
      individualRelief: 9000,
      spouseRelief: 4000,
      disabledRelief: 7000,
      disabledSpouseRelief: 6000,
      childRelief: 2000,
      epfReliefCap: 4000,
      brackets: [
        { from: 0, rate: 0, b13: -400, b2: -800 },
        { from: 5000, rate: 1, b13: -400, b2: -800 },
        { from: 20000, rate: 3, b13: -250, b2: -650 },
        { from: 35000, rate: 6, b13: 600, b2: 600 },
        { from: 50000, rate: 11, b13: 1500, b2: 1500 },
        { from: 70000, rate: 19, b13: 3700, b2: 3700 },
        { from: 100000, rate: 25, b13: 9400, b2: 9400 },
        { from: 400000, rate: 26, b13: 84400, b2: 84400 },
        { from: 600000, rate: 28, b13: 136400, b2: 136400 },
        { from: 2000000, rate: 30, b13: 528400, b2: 528400 },
      ],
      nonResidentRate: 30,
      minimumDeduction: 10,
    },
    minimumWage: 1700,
  };
}

export const DEFAULT_RULES_NAME = "Malaysia statutory rates from June 2026";
export const DEFAULT_RULES_EFFECTIVE = "2026-06-01";

export const SOURCES = `Compiled from secondary sources; the official sites (kwsp.gov.my, perkeso.gov.my, hasil.gov.my) refused connections from the build server. Check every item against the official documents before marking this rule set verified.

EPF (KWSP, Third Schedule, EPF Act 1991)
- Below 60: employee 11%; employer 13% for wages up to RM5,000, 12% above. Citizens 60+: employee 0%, employer 4%.
- Permanent residents 60+: 5.5% / 6.5% — LOW CONFIDENCE, confirm.
- Non-citizens (from October 2025 wages): 2% employee, 2% employer; minimum wage base RM1,700 — confirm.
- Bands: RM20 steps to RM5,000, RM100 steps to RM20,000, worked on the band's upper limit and rounded up to the next ringgit; exact wage above RM20,000.
- Cross-checks reproduced: wages RM3,250 → employee RM359, employer RM424; non-citizen RM1,751 → RM36 + RM36.

SOCSO (Act 4) — wage ceiling RM6,000 (since October 2024)
- First category (below 60): employer 1.75%, employee 0.5%. Second category (60+, and non-citizen workers): employer 1.25% only.
- TABLE IS GENERATED from the rates (band midpoint, nearest 5 sen). It matches the published figures we could check (e.g. RM1,000.01–1,100 → 18.35 / 5.25; RM3,000.01–3,100 → 53.35 / 15.25; ceiling → 104.15 / 29.75) but is NOT the official schedule. Import the official PERKESO table.

EIS (Act 800) — 0.2% + 0.2%, ceiling RM6,000; ages 18–60; non-citizens exempt. Generated table (RM3,000.01–3,100 → 6.10; ceiling → 11.90).

LINDUNG 24 Jam (non-occupational accident scheme) — employee-only 0.75% from 1 June 2026, ceiling RM6,000 (RM3,000.01–3,100 → 22.85; ceiling → 44.65). Generated table. One report says the scheme became optional for some employees from July 2026 — UNRESOLVED; switch it off here or per employee if that applies.

HRD Corp levy — 1% of monthly wages for employers with 10+ Malaysian employees; 0.5% optional for 5–9. Set in Settings → Payroll (registration and rate), not in this rule set.

PCB / MTD (LHDN Specification for MTD Calculations Using Computerised Calculation, 2026)
- MTD = [(P − M) × R + B − (Z + X)] / (n + 1); EPF relief capped at RM4,000 a year; rounded up to 5 sen; not deducted below RM10.
- Reliefs: individual RM9,000; spouse RM4,000; child RM2,000 per unit; disabled individual RM7,000 and disabled spouse RM6,000 — the last two are LOW CONFIDENCE.
- Brackets and B values as listed (rebate of RM400, or RM800 for category 2, up to RM35,000 chargeable income). A 2027 specification exists: add a new rule set effective 1 January 2027 when it is confirmed.

Minimum wage: RM1,700 a month.`;
