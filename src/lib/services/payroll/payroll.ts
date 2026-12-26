/**
 * Payroll runs: draft → (generate, adjust, recalculate) → approved (journal posted) → paid,
 * plus statutory remittances and void.
 *
 * Safeguards
 *  - A run uses the statutory rule set effective for its month and stores a copy of it.
 *  - It cannot be approved unless that rule set has been verified by an authorised person, has not
 *    changed since the run was calculated, and earlier months of the year are approved (MTD depends
 *    on year-to-date figures).
 *  - Approved runs are frozen by a database trigger; corrections are made by voiding (which reverses
 *    the journal) or with arrears/deductions in a later month.
 */
import { and, asc, eq, inArray, isNull, lt, ne, sql } from "drizzle-orm";
import { z } from "zod";
import { db, schema, type DbOrTx, type Tx } from "@/lib/db";
import { ACC } from "@/lib/db/seed-data";
import { audit } from "@/lib/audit";
import { DomainError } from "@/lib/errors";
import { fromSen, toSen } from "@/lib/money";
import { nextNumber } from "@/lib/sequences";
import { getSettings } from "@/lib/settings";
import { postEntry, reverseEntry } from "../ledger";
import { bankLedgerCode, unpaidLeaveDaysInMonth } from "../hr";
import { RULES_SCHEMA, ageOn, computeItem, daysInMonth, employedDaysInMonth, type EmployeeStatutoryProfile, type PayLine, type StatutoryRules } from "./statutory";
import { PREPARING_ACTIONS, preparedBy } from "../segregation";
import { recordDirectVoucher } from "../voucher-records";

export class PayrollError extends DomainError {}

export const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
export const periodLabel = (y: number, m: number) => `${MONTHS[m - 1]} ${y}`;
export const monthStart = (y: number, m: number) => `${y}-${String(m).padStart(2, "0")}-01`;
export const monthEnd = (y: number, m: number) => `${y}-${String(m).padStart(2, "0")}-${String(daysInMonth(y, m)).padStart(2, "0")}`;

type Run = typeof schema.payrollRuns.$inferSelect;
type Employee = typeof schema.employees.$inferSelect;

/* ───────────── Rule sets ───────────── */

export async function ruleSetFor(tx: DbOrTx, year: number, month: number) {
  const [rs] = await tx
    .select()
    .from(schema.statutoryRuleSets)
    .where(sql`${schema.statutoryRuleSets.effectiveFrom} <= ${monthEnd(year, month)}`)
    .orderBy(sql`${schema.statutoryRuleSets.effectiveFrom} DESC`)
    .limit(1);
  return rs ?? null;
}

export function parseRules(raw: unknown): StatutoryRules {
  const r = RULES_SCHEMA.safeParse(raw);
  if (!r.success) throw new PayrollError(`The statutory rule set is incomplete or invalid: ${r.error.issues.slice(0, 3).map((i) => `${i.path.join(".")} ${i.message}`).join("; ")}`);
  return r.data;
}

const stable = (v: unknown) => JSON.stringify(v, (_k, val) => (val && typeof val === "object" && !Array.isArray(val) ? Object.fromEntries(Object.entries(val).sort(([a], [b]) => a.localeCompare(b))) : val));

/* ───────────── Run lifecycle ───────────── */

export const CREATE_RUN_SCHEMA = z.object({
  year: z.coerce.number().int().min(2020).max(2100),
  month: z.coerce.number().int().min(1).max(12),
  payDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  notes: z.string().trim().max(500).nullish(),
});

export async function createRun(userId: string, raw: unknown) {
  const input = CREATE_RUN_SCHEMA.parse(raw);
  if (input.payDate < monthStart(input.year, input.month)) throw new PayrollError("The pay date cannot be before the start of the payroll month");
  return db().transaction(async (tx) => {
    const [existing] = await tx
      .select({ runNo: schema.payrollRuns.runNo })
      .from(schema.payrollRuns)
      .where(and(eq(schema.payrollRuns.periodYear, input.year), eq(schema.payrollRuns.periodMonth, input.month), ne(schema.payrollRuns.status, "void")))
      .limit(1);
    if (existing) throw new PayrollError(`${existing.runNo} already exists for ${periodLabel(input.year, input.month)}`);
    const rs = await ruleSetFor(tx, input.year, input.month);
    if (!rs) throw new PayrollError(`No statutory rule set is effective for ${periodLabel(input.year, input.month)}. Add one in HR & Payroll → Setup.`);
    const runNo = await nextNumber(tx, "PAY", { pad: 4 });
    const [run] = await tx
      .insert(schema.payrollRuns)
      .values({ runNo, periodYear: input.year, periodMonth: input.month, payDate: input.payDate, notes: input.notes ?? null, createdBy: userId })
      .returning();
    await audit({ userId, action: "payroll.run.create", entityType: "payroll_run", entityId: run.id, summary: `${runNo} ${periodLabel(input.year, input.month)}` }, tx);
    await generateItems(tx, run.id, userId);
    return { id: run.id, runNo };
  });
}

async function lockDraft(tx: Tx, runId: string): Promise<Run> {
  const [run] = await tx.select().from(schema.payrollRuns).where(eq(schema.payrollRuns.id, runId)).for("update").limit(1);
  if (!run) throw new PayrollError("Payroll run not found");
  if (run.status !== "draft") throw new PayrollError(`This payroll run is ${run.status}; only draft runs can be changed`);
  return run;
}

function statutoryProfile(e: Employee): EmployeeStatutoryProfile {
  return {
    residency: e.residency,
    dateOfBirth: e.dateOfBirth,
    epfEnabled: e.epfEnabled,
    epfEmployeeRate: e.epfEmployeeRate == null ? null : Number(e.epfEmployeeRate),
    epfEmployerRate: e.epfEmployerRate == null ? null : Number(e.epfEmployerRate),
    socsoEnabled: e.socsoEnabled,
    socsoCategory: e.socsoCategory,
    eisEnabled: e.eisEnabled,
    lindungEnabled: e.lindungEnabled,
    hrdEnabled: e.hrdEnabled,
    pcbEnabled: e.pcbEnabled,
    taxResident: e.taxResident,
    pcbCategory: e.pcbCategory,
    childReliefUnits: e.childReliefUnits,
    disabled: e.disabled,
    spouseDisabled: e.spouseDisabled,
    zakatMonthly: Number(e.zakatMonthly),
  };
}

function snapshotProfile(e: Employee, run: Run) {
  return {
    employeeNo: e.employeeNo,
    fullName: e.fullName,
    department: e.department,
    position: e.position,
    residency: e.residency,
    identityLast4: e.identityLast4,
    ageAtMonthEnd: e.dateOfBirth ? ageOn(e.dateOfBirth, monthEnd(run.periodYear, run.periodMonth)) : null,
    pcbCategory: e.pcbCategory,
    childReliefUnits: e.childReliefUnits,
    taxResident: e.taxResident,
    paymentMethod: e.paymentMethod,
    hireDate: e.hireDate,
    terminationDate: e.terminationDate,
  };
}

/** Year-to-date figures for MTD: earlier approved months of this employer plus a previous employer's TP3. */
export async function yearToDate(tx: DbOrTx, e: Employee, year: number, month: number) {
  const [r] = await tx
    .select({
      gross: sql<string>`COALESCE(SUM(${schema.payrollItems.grossNormal} + ${schema.payrollItems.grossAdditional}), 0)`,
      epf: sql<string>`COALESCE(SUM(${schema.payrollItems.epfEmployee}), 0)`,
      pcb: sql<string>`COALESCE(SUM(${schema.payrollItems.pcb}), 0)`,
      zakat: sql<string>`COALESCE(SUM(${schema.payrollItems.zakat}), 0)`,
      reliefs: sql<string>`COALESCE(SUM(${schema.payrollItems.reliefs}), 0)`,
    })
    .from(schema.payrollItems)
    .innerJoin(schema.payrollRuns, eq(schema.payrollRuns.id, schema.payrollItems.runId))
    .where(
      and(
        eq(schema.payrollItems.employeeId, e.id),
        eq(schema.payrollRuns.periodYear, year),
        lt(schema.payrollRuns.periodMonth, month),
        inArray(schema.payrollRuns.status, ["approved", "paid"]),
      ),
    );
  const tp3 = e.tp3Year === year;
  return {
    gross: Number(r.gross) + (tp3 ? Number(e.tp3Gross) : 0),
    epf: Number(r.epf) + (tp3 ? Number(e.tp3Epf) : 0),
    pcb: Number(r.pcb) + (tp3 ? Number(e.tp3Pcb) : 0),
    zakat: Number(r.zakat) + (tp3 ? Number(e.tp3Zakat) : 0),
    reliefs: Number(r.reliefs),
  };
}

type LineRow = Omit<typeof schema.payrollItemLines.$inferInsert, "itemId">;

const toPayLine = (l: Pick<LineRow, "kind" | "amount" | "epf" | "socso" | "eis" | "hrd" | "pcb" | "source" | "code">): PayLine => ({
  kind: l.kind,
  amount: Number(l.amount),
  epf: l.epf,
  socso: l.socso,
  eis: l.eis,
  hrd: l.hrd,
  pcb: l.pcb,
  reimbursement: l.source === "claim" || l.code === "REIMBURSE",
});

function itemValues(r: ReturnType<typeof computeItem>) {
  const m = (v: number) => fromSen(Math.round(v * 100));
  return {
    grossPay: m(r.grossPay),
    totalDeductions: m(r.totalDeductions),
    netPay: m(r.netPay),
    reimbursements: m(r.reimbursements),
    epfWage: m(r.epfWage),
    socsoWage: m(r.socsoWage),
    eisWage: m(r.eisWage),
    hrdWage: m(r.hrdWage),
    epfEmployee: m(r.epfEmployee),
    epfEmployer: m(r.epfEmployer),
    socsoEmployee: m(r.socsoEmployee),
    socsoEmployer: m(r.socsoEmployer),
    eisEmployee: m(r.eisEmployee),
    eisEmployer: m(r.eisEmployer),
    lindungEmployee: m(r.lindungEmployee),
    hrdLevy: m(r.hrdLevy),
    grossNormal: m(r.grossNormal),
    grossAdditional: m(r.grossAdditional),
    epfOnAdditional: m(r.epfOnAdditional),
    reliefs: m(r.reliefs),
    pcb: m(r.pcb),
    pcbAdditional: m(r.pcbAdditional),
    zakat: m(r.zakat),
    otherDeductions: m(r.otherDeductions),
    employerCost: m(r.employerCost),
    trace: r.trace,
    warnings: r.warnings,
  };
}

/**
 * (Re)builds every employee's lines for a draft run from current records: basic pay (pro-rated for
 * part months), approved unpaid leave, recurring items and approved claims. Manual lines, MTD
 * overrides and notes entered on the run are kept.
 */
export async function generateItems(tx: Tx, runId: string, userId: string) {
  const run = await lockDraft(tx, runId);
  const { periodYear: y, periodMonth: m } = run;
  const rs = await ruleSetFor(tx, y, m);
  if (!rs) throw new PayrollError(`No statutory rule set is effective for ${periodLabel(y, m)}`);
  const rules = parseRules(rs.rules);
  const hr = await getSettings("hr", tx);
  const first = monthStart(y, m);
  const last = monthEnd(y, m);
  const dim = daysInMonth(y, m);

  // Keep what people entered by hand.
  const existing = await tx.select().from(schema.payrollItems).where(eq(schema.payrollItems.runId, runId));
  const kept = new Map<string, { lines: LineRow[]; pcbOverride: string | null; notes: string | null }>();
  for (const it of existing) {
    const manual = await tx.select().from(schema.payrollItemLines).where(and(eq(schema.payrollItemLines.itemId, it.id), eq(schema.payrollItemLines.source, "manual")));
    kept.set(it.employeeId, { lines: manual.map(({ id: _i, itemId: _it, ...l }) => l), pcbOverride: it.pcbOverride, notes: it.notes });
  }
  await tx.delete(schema.payrollItems).where(eq(schema.payrollItems.runId, runId));
  await tx.update(schema.expenseClaims).set({ payrollRunId: null }).where(and(eq(schema.expenseClaims.payrollRunId, runId), eq(schema.expenseClaims.status, "approved")));

  const emps = await tx
    .select()
    .from(schema.employees)
    .where(and(sql`${schema.employees.hireDate} <= ${last}`, sql`(${schema.employees.terminationDate} IS NULL OR ${schema.employees.terminationDate} >= ${first})`))
    .orderBy(asc(schema.employees.employeeNo));
  const types = await tx.select().from(schema.payItemTypes);
  const typeByCode = new Map(types.map((t) => [t.code, t]));
  const typeById = new Map(types.map((t) => [t.id, t]));
  const basicType = typeByCode.get("BASIC");
  const unpaidType = typeByCode.get("UNPAID");
  const reimbType = typeByCode.get("REIMBURSE");
  if (!basicType || !unpaidType || !reimbType) throw new PayrollError("System pay items are missing. Run the reference-data seed.");

  const flags = (t: typeof basicType) => ({ itemTypeId: t.id, code: t.code, kind: t.kind, epf: t.epf, socso: t.socso, eis: t.eis, hrd: t.hrd, pcb: t.pcb, accountCode: t.accountCode });

  let gross = 0;
  let net = 0;
  let cost = 0;
  for (const e of emps) {
    const daysPaid = employedDaysInMonth(y, m, e.hireDate, e.terminationDate);
    if (daysPaid <= 0) continue;
    const basic = toSen(e.basicSalary);
    const factor = daysPaid / dim;
    const lines: LineRow[] = [];
    let order = 0;
    const basicPaid = daysPaid === dim ? basic : Math.round(basic * factor);
    lines.push({ ...flags(basicType), description: daysPaid === dim ? "Basic salary" : `Basic salary (${daysPaid} of ${dim} days)`, amount: fromSen(basicPaid), source: "basic", sortOrder: order++ });

    const unpaidDays = await unpaidLeaveDaysInMonth(tx, e.id, y, m);
    if (unpaidDays > 0) {
      const deduction = Math.min(basicPaid, Math.round((basic / hr.unpaidLeaveDivisor) * unpaidDays));
      lines.push({ ...flags(unpaidType), description: `Unpaid leave (${unpaidDays} day${unpaidDays === 1 ? "" : "s"} × basic ÷ ${hr.unpaidLeaveDivisor})`, amount: fromSen(-deduction), source: "unpaid_leave", sortOrder: order++ });
    }

    const recurring = await tx
      .select()
      .from(schema.employeeRecurringItems)
      .where(
        and(
          eq(schema.employeeRecurringItems.employeeId, e.id),
          sql`(${schema.employeeRecurringItems.startDate} IS NULL OR ${schema.employeeRecurringItems.startDate} <= ${last})`,
          sql`(${schema.employeeRecurringItems.endDate} IS NULL OR ${schema.employeeRecurringItems.endDate} >= ${first})`,
        ),
      );
    for (const r of recurring) {
      const t = typeById.get(r.itemTypeId);
      if (!t || !t.isActive) continue;
      // Recurring earnings follow the same proration as basic pay in a part month.
      const amt = t.kind === "earning" && daysPaid !== dim ? Math.round(toSen(r.amount) * factor) : toSen(r.amount);
      lines.push({ ...flags(t), description: r.description || t.name, amount: fromSen(amt), source: "recurring", sourceId: r.id, sortOrder: order++ });
    }

    if (hr.claimsViaPayroll) {
      const claims = await tx
        .select({ id: schema.expenseClaims.id, no: schema.expenseClaims.claimNo, amount: schema.expenseClaims.amount, description: schema.expenseClaims.description, code: schema.accounts.code })
        .from(schema.expenseClaims)
        .innerJoin(schema.expenseCategories, eq(schema.expenseCategories.id, schema.expenseClaims.categoryId))
        .innerJoin(schema.accounts, eq(schema.accounts.id, schema.expenseCategories.accountId))
        .where(and(eq(schema.expenseClaims.employeeId, e.id), eq(schema.expenseClaims.status, "approved"), isNull(schema.expenseClaims.payrollRunId), sql`${schema.expenseClaims.expenseDate} <= ${last}`));
      for (const c of claims) {
        lines.push({ ...flags(reimbType), description: `Claim ${c.no}: ${c.description}`, amount: c.amount, accountCode: c.code, source: "claim", sourceId: c.id, sortOrder: order++ });
        await tx.update(schema.expenseClaims).set({ payrollRunId: runId }).where(eq(schema.expenseClaims.id, c.id));
      }
    }

    const keep = kept.get(e.id);
    for (const l of keep?.lines ?? []) lines.push({ ...l, sortOrder: order++ });

    const result = computeItem({
      year: y,
      month: m,
      lines: lines.map(toPayLine),
      profile: statutoryProfile(e),
      ytd: await yearToDate(tx, e, y, m),
      rules,
      hrd: { registered: hr.hrdRegistered, rate: hr.hrdRate },
      pcbOverride: keep?.pcbOverride == null ? null : Number(keep.pcbOverride),
    });
    if (basic > 0 && basic < toSen(rules.minimumWage) && e.employmentType !== "part_time" && e.employmentType !== "intern") {
      result.warnings.push(`Basic salary is below the minimum wage of RM${rules.minimumWage} in the rule set.`);
    }
    const [item] = await tx
      .insert(schema.payrollItems)
      .values({
        runId,
        employeeId: e.id,
        profile: snapshotProfile(e, run),
        daysInMonth: dim,
        daysPaid,
        unpaidLeaveDays: String(unpaidDays),
        basicSalary: e.basicSalary,
        pcbOverride: keep?.pcbOverride ?? null,
        notes: keep?.notes ?? null,
        ...itemValues(result),
      })
      .returning({ id: schema.payrollItems.id });
    await tx.insert(schema.payrollItemLines).values(lines.map((l) => ({ ...l, itemId: item.id })));
    gross += toSen(result.grossPay);
    net += toSen(result.netPay);
    cost += toSen(result.employerCost);
  }
  const count = await tx.select({ n: sql<number>`count(*)::int` }).from(schema.payrollItems).where(eq(schema.payrollItems.runId, runId));
  await tx
    .update(schema.payrollRuns)
    .set({
      ruleSetId: rs.id,
      ruleSnapshot: rs.rules,
      ruleSetVerified: rs.status === "verified",
      totalGross: fromSen(gross),
      totalNet: fromSen(net),
      totalEmployerCost: fromSen(cost),
      employeeCount: count[0].n,
      computedAt: new Date(),
      updatedAt: new Date(),
    })
    .where(eq(schema.payrollRuns.id, runId));
  await audit({ userId, action: "payroll.run.generate", entityType: "payroll_run", entityId: runId, summary: `${run.runNo}: ${count[0].n} employee(s), gross RM ${fromSen(gross)} using "${rs.name}"` }, tx);
}

export async function regenerateRun(userId: string, runId: string) {
  return db().transaction((tx) => generateItems(tx, runId, userId));
}

/** Recalculates statutory figures for every item from its current lines (no lines are rebuilt). */
async function recalcAll(tx: Tx, run: Run, opts: { write: boolean }) {
  const rs = await ruleSetFor(tx, run.periodYear, run.periodMonth);
  if (!rs) throw new PayrollError("No statutory rule set is effective for this month");
  const rules = parseRules(rs.rules);
  const hr = await getSettings("hr", tx);
  const items = await tx.select().from(schema.payrollItems).where(eq(schema.payrollItems.runId, run.id));
  let gross = 0;
  let net = 0;
  let cost = 0;
  const changed: string[] = [];
  for (const it of items) {
    const [e] = await tx.select().from(schema.employees).where(eq(schema.employees.id, it.employeeId)).limit(1);
    const lines = await tx.select().from(schema.payrollItemLines).where(eq(schema.payrollItemLines.itemId, it.id));
    const result = computeItem({
      year: run.periodYear,
      month: run.periodMonth,
      lines: lines.map(toPayLine),
      profile: statutoryProfile(e),
      ytd: await yearToDate(tx, e, run.periodYear, run.periodMonth),
      rules,
      hrd: { registered: hr.hrdRegistered, rate: hr.hrdRate },
      pcbOverride: it.pcbOverride == null ? null : Number(it.pcbOverride),
    });
    const v = itemValues(result);
    const keys = ["grossPay", "netPay", "epfEmployee", "epfEmployer", "socsoEmployee", "socsoEmployer", "eisEmployee", "eisEmployer", "lindungEmployee", "hrdLevy", "pcb", "zakat", "otherDeductions"] as const;
    if (keys.some((k) => toSen(v[k]) !== toSen(it[k]))) changed.push((it.profile as { fullName?: string }).fullName ?? it.employeeId);
    // Keep warnings raised while building lines (e.g. minimum wage) that computeItem does not know about.
    const extra = (it.warnings ?? []).filter((w) => w.startsWith("Basic salary is below"));
    if (opts.write) await tx.update(schema.payrollItems).set({ ...v, warnings: [...v.warnings, ...extra] }).where(eq(schema.payrollItems.id, it.id));
    gross += toSen(v.grossPay);
    net += toSen(v.netPay);
    cost += toSen(v.employerCost);
  }
  if (opts.write) {
    await tx
      .update(schema.payrollRuns)
      .set({ ruleSetId: rs.id, ruleSnapshot: rs.rules, ruleSetVerified: rs.status === "verified", totalGross: fromSen(gross), totalNet: fromSen(net), totalEmployerCost: fromSen(cost), computedAt: new Date(), updatedAt: new Date() })
      .where(eq(schema.payrollRuns.id, run.id));
  }
  return { changed, rs };
}

export async function recalculateRun(userId: string, runId: string) {
  return db().transaction(async (tx) => {
    const run = await lockDraft(tx, runId);
    const { changed } = await recalcAll(tx, run, { write: true });
    await audit({ userId, action: "payroll.run.recalculate", entityType: "payroll_run", entityId: runId, summary: `${run.runNo}: ${changed.length} item(s) changed` }, tx);
    return { changed };
  });
}

async function recalcItem(tx: Tx, run: Run, itemId: string) {
  const [it] = await tx.select().from(schema.payrollItems).where(and(eq(schema.payrollItems.id, itemId), eq(schema.payrollItems.runId, run.id))).limit(1);
  if (!it) throw new PayrollError("Payroll item not found");
  const rules = parseRules(run.ruleSnapshot);
  const hr = await getSettings("hr", tx);
  const [e] = await tx.select().from(schema.employees).where(eq(schema.employees.id, it.employeeId)).limit(1);
  const lines = await tx.select().from(schema.payrollItemLines).where(eq(schema.payrollItemLines.itemId, it.id));
  const result = computeItem({
    year: run.periodYear,
    month: run.periodMonth,
    lines: lines.map(toPayLine),
    profile: statutoryProfile(e),
    ytd: await yearToDate(tx, e, run.periodYear, run.periodMonth),
    rules,
    hrd: { registered: hr.hrdRegistered, rate: hr.hrdRate },
    pcbOverride: it.pcbOverride == null ? null : Number(it.pcbOverride),
  });
  const extra = (it.warnings ?? []).filter((w) => w.startsWith("Basic salary is below"));
  const v = itemValues(result);
  await tx.update(schema.payrollItems).set({ ...v, warnings: [...v.warnings, ...extra] }).where(eq(schema.payrollItems.id, it.id));
  const [t] = await tx
    .select({
      gross: sql<string>`COALESCE(SUM(${schema.payrollItems.grossPay}),0)`,
      net: sql<string>`COALESCE(SUM(${schema.payrollItems.netPay}),0)`,
      cost: sql<string>`COALESCE(SUM(${schema.payrollItems.employerCost}),0)`,
    })
    .from(schema.payrollItems)
    .where(eq(schema.payrollItems.runId, run.id));
  await tx.update(schema.payrollRuns).set({ totalGross: t.gross, totalNet: t.net, totalEmployerCost: t.cost, updatedAt: new Date() }).where(eq(schema.payrollRuns.id, run.id));
}

/* ───────────── Manual adjustments on a draft run ───────────── */

export const LINE_SCHEMA = z.object({
  itemTypeId: z.string().uuid(),
  description: z.string().trim().max(200).nullish(),
  amount: z.number().refine((v) => v !== 0, "Enter an amount").refine((v) => Math.abs(v) <= 1_000_000, "Amount too large"),
});

export async function addManualLine(userId: string, runId: string, itemId: string, raw: unknown) {
  const input = LINE_SCHEMA.parse(raw);
  return db().transaction(async (tx) => {
    const run = await lockDraft(tx, runId);
    const [it] = await tx.select({ id: schema.payrollItems.id, profile: schema.payrollItems.profile }).from(schema.payrollItems).where(and(eq(schema.payrollItems.id, itemId), eq(schema.payrollItems.runId, runId))).limit(1);
    if (!it) throw new PayrollError("Payroll item not found");
    const [t] = await tx.select().from(schema.payItemTypes).where(eq(schema.payItemTypes.id, input.itemTypeId)).limit(1);
    if (!t || !t.isActive) throw new PayrollError("Pay item not found");
    if (["BASIC", "UNPAID"].includes(t.code)) throw new PayrollError(`${t.name} is calculated from the employee record and approved leave`);
    if (input.amount < 0 && t.kind !== "earning") throw new PayrollError("Deductions and reliefs are entered as positive amounts");
    await tx.insert(schema.payrollItemLines).values({
      itemId,
      itemTypeId: t.id,
      code: t.code,
      description: input.description || t.name,
      kind: t.kind,
      amount: fromSen(toSen(input.amount)),
      epf: t.epf,
      socso: t.socso,
      eis: t.eis,
      hrd: t.hrd,
      pcb: t.pcb,
      accountCode: t.accountCode,
      source: "manual",
      sortOrder: 100,
    });
    await recalcItem(tx, run, itemId);
    await audit({ userId, action: "payroll.line.add", entityType: "payroll_run", entityId: runId, summary: `${run.runNo} ${(it.profile as { employeeNo?: string }).employeeNo}: ${t.name} RM ${input.amount.toFixed(2)}` }, tx);
  });
}

export async function removeManualLine(userId: string, runId: string, itemId: string, lineId: string) {
  return db().transaction(async (tx) => {
    const run = await lockDraft(tx, runId);
    const [line] = await tx
      .delete(schema.payrollItemLines)
      .where(and(eq(schema.payrollItemLines.id, lineId), eq(schema.payrollItemLines.itemId, itemId), eq(schema.payrollItemLines.source, "manual")))
      .returning();
    if (!line) throw new PayrollError("Only lines added by hand can be removed; change recurring items or leave at source and regenerate");
    await recalcItem(tx, run, itemId);
    await audit({ userId, action: "payroll.line.remove", entityType: "payroll_run", entityId: runId, summary: `${run.runNo}: removed ${line.description} RM ${line.amount}` }, tx);
  });
}

/**
 * Takes a claim out of the draft payroll run it was brought into (when the claim is cancelled): removes its
 * reimbursement line, recalculates that employee and releases the claim. Refused once the run is approved, because
 * the claim is then paid with that run's salaries. Counts as preparing the run, so whoever does it cannot approve it.
 */
export async function removeClaimFromRun(tx: Tx, userId: string, claim: { id: string; claimNo: string; payrollRunId: string }) {
  const [run] = await tx.select().from(schema.payrollRuns).where(eq(schema.payrollRuns.id, claim.payrollRunId)).for("update").limit(1);
  if (!run) throw new PayrollError("Payroll run not found");
  if (run.status !== "draft") {
    throw new PayrollError(`${claim.claimNo} is in payroll run ${run.runNo}, which is ${run.status}: it is paid with that run's salaries. Correct it with a deduction in a later run.`);
  }
  const lines = await tx
    .select({ id: schema.payrollItemLines.id, itemId: schema.payrollItemLines.itemId, amount: schema.payrollItemLines.amount })
    .from(schema.payrollItemLines)
    .innerJoin(schema.payrollItems, eq(schema.payrollItems.id, schema.payrollItemLines.itemId))
    .where(and(eq(schema.payrollItems.runId, run.id), eq(schema.payrollItemLines.source, "claim"), eq(schema.payrollItemLines.sourceId, claim.id)));
  for (const l of lines) await tx.delete(schema.payrollItemLines).where(eq(schema.payrollItemLines.id, l.id));
  for (const itemId of new Set(lines.map((l) => l.itemId))) await recalcItem(tx, run, itemId);
  await tx.update(schema.expenseClaims).set({ payrollRunId: null }).where(eq(schema.expenseClaims.id, claim.id));
  await audit(
    { userId, action: "payroll.line.remove", entityType: "payroll_run", entityId: run.id, summary: `${run.runNo}: removed claim ${claim.claimNo}${lines.length ? ` RM ${lines[0].amount}` : ""} (claim cancelled)` },
    tx,
  );
  return run.runNo;
}

export const ITEM_PATCH_SCHEMA = z.object({
  pcbOverride: z.number().min(0).max(1_000_000).nullable().optional(),
  notes: z.string().trim().max(500).nullable().optional(),
});

export async function updateItem(userId: string, runId: string, itemId: string, raw: unknown) {
  const input = ITEM_PATCH_SCHEMA.parse(raw);
  return db().transaction(async (tx) => {
    const run = await lockDraft(tx, runId);
    const set: Partial<typeof schema.payrollItems.$inferInsert> = {};
    if (input.pcbOverride !== undefined) set.pcbOverride = input.pcbOverride === null ? null : fromSen(toSen(input.pcbOverride));
    if (input.notes !== undefined) set.notes = input.notes || null;
    const [it] = await tx.update(schema.payrollItems).set(set).where(and(eq(schema.payrollItems.id, itemId), eq(schema.payrollItems.runId, runId))).returning({ profile: schema.payrollItems.profile });
    if (!it) throw new PayrollError("Payroll item not found");
    if (input.pcbOverride !== undefined) await recalcItem(tx, run, itemId);
    await audit(
      {
        userId,
        action: "payroll.item.update",
        entityType: "payroll_run",
        entityId: runId,
        summary: `${run.runNo} ${(it.profile as { employeeNo?: string }).employeeNo}: ${input.pcbOverride !== undefined ? (input.pcbOverride === null ? "MTD override removed" : `MTD override RM ${input.pcbOverride.toFixed(2)}`) : "notes updated"}`,
      },
      tx,
    );
  });
}

/* ───────────── Approval & ledger ───────────── */

export const PAYROLL_ACCOUNTS = {
  employerEpf: ACC.employerEpf,
  employerSocsoEis: ACC.employerSocsoEis,
  hrdExpense: ACC.hrdLevy,
  salariesPayable: "2310",
  epf: "2320",
  socso: "2330",
  eis: "2340",
  pcb: "2350",
  zakat: "2360",
  hrd: "2370",
} as const;

/** Builds the accrual entry for a run: expenses and employer contributions against the payables. */
export async function accrualLines(tx: DbOrTx, runId: string) {
  const items = await tx.select().from(schema.payrollItems).where(eq(schema.payrollItems.runId, runId));
  const net = new Map<string, number>();
  const add = (code: string, debitSen: number) => net.set(code, (net.get(code) ?? 0) + debitSen);
  for (const it of items) {
    const lines = await tx.select().from(schema.payrollItemLines).where(eq(schema.payrollItemLines.itemId, it.id));
    for (const l of lines) {
      if (l.kind === "earning") add(l.accountCode, toSen(l.amount));
      else if (l.kind === "deduction") add(l.accountCode, -toSen(l.amount));
    }
    add(PAYROLL_ACCOUNTS.employerEpf, toSen(it.epfEmployer));
    add(PAYROLL_ACCOUNTS.employerSocsoEis, toSen(it.socsoEmployer) + toSen(it.eisEmployer));
    add(PAYROLL_ACCOUNTS.hrdExpense, toSen(it.hrdLevy));
    add(PAYROLL_ACCOUNTS.salariesPayable, -toSen(it.netPay));
    add(PAYROLL_ACCOUNTS.epf, -(toSen(it.epfEmployee) + toSen(it.epfEmployer)));
    add(PAYROLL_ACCOUNTS.socso, -(toSen(it.socsoEmployee) + toSen(it.socsoEmployer) + toSen(it.lindungEmployee)));
    add(PAYROLL_ACCOUNTS.eis, -(toSen(it.eisEmployee) + toSen(it.eisEmployer)));
    add(PAYROLL_ACCOUNTS.pcb, -toSen(it.pcb));
    add(PAYROLL_ACCOUNTS.zakat, -toSen(it.zakat));
    add(PAYROLL_ACCOUNTS.hrd, -toSen(it.hrdLevy));
  }
  return [...net.entries()].filter(([, v]) => v !== 0).map(([account, v]) => (v > 0 ? { account, debit: v } : { account, credit: -v }));
}

/** Checks that must pass before approval; returned as messages so the screen can show them up front. */
export async function approvalBlockers(tx: DbOrTx, run: Run): Promise<string[]> {
  const out: string[] = [];
  if (run.status !== "draft") return [`The run is ${run.status}`];
  if (run.employeeCount === 0) out.push("The run has no employees");
  const rs = await ruleSetFor(tx, run.periodYear, run.periodMonth);
  if (!rs) out.push("No statutory rule set is effective for this month");
  else {
    if (rs.id !== run.ruleSetId) out.push(`A different rule set ("${rs.name}") now applies to this month — recalculate the run`);
    else if (stable(rs.rules) !== stable(run.ruleSnapshot)) out.push("The statutory rule set was edited after this run was calculated — recalculate the run");
    if (rs.status !== "verified") out.push(`The statutory rule set "${rs.name}" has not been verified against the official KWSP, PERKESO and LHDN tables`);
  }
  const earlier = await tx
    .select({ runNo: schema.payrollRuns.runNo, month: schema.payrollRuns.periodMonth })
    .from(schema.payrollRuns)
    .where(and(eq(schema.payrollRuns.periodYear, run.periodYear), lt(schema.payrollRuns.periodMonth, run.periodMonth), eq(schema.payrollRuns.status, "draft")));
  for (const e of earlier) out.push(`Approve ${e.runNo} (${periodLabel(run.periodYear, e.month)}) first — MTD uses year-to-date figures`);
  const neg = await tx
    .select({ profile: schema.payrollItems.profile })
    .from(schema.payrollItems)
    .where(and(eq(schema.payrollItems.runId, run.id), sql`${schema.payrollItems.netPay} < 0`));
  for (const n of neg) out.push(`Net pay is negative for ${(n.profile as { fullName?: string }).fullName}`);
  return out;
}

export async function approveRun(userId: string, runId: string) {
  return db().transaction(async (tx) => {
    const run = await lockDraft(tx, runId);
    if ((await preparedBy(tx, "payroll_run", run.id, [...PREPARING_ACTIONS.payroll_run], [run.createdBy])).has(userId)) {
      throw new PayrollError("You prepared this payroll run (created it, or added, removed or overrode lines), so someone else must approve it");
    }
    const blockers = await approvalBlockers(tx, run);
    if (blockers.length) throw new PayrollError(blockers.join(". "));
    // Year-to-date figures or employee details may have changed since the last calculation.
    const { changed } = await recalcAll(tx, run, { write: false });
    if (changed.length) throw new PayrollError(`Figures have changed since the last calculation for ${changed.slice(0, 5).join(", ")}${changed.length > 5 ? "…" : ""}. Recalculate and review before approving.`);
    const je = await postEntry(tx, {
      date: monthEnd(run.periodYear, run.periodMonth),
      description: `Payroll ${run.runNo} — ${periodLabel(run.periodYear, run.periodMonth)}`,
      sourceType: "payroll_run",
      sourceId: run.id,
      sourceEvent: "accrual",
      lines: await accrualLines(tx, run.id),
      userId,
    });
    await tx.update(schema.payrollRuns).set({ status: "approved", approvedBy: userId, approvedAt: new Date(), journalEntryId: je?.id ?? null, updatedAt: new Date() }).where(eq(schema.payrollRuns.id, runId));
    await audit(
      { userId, action: "payroll.run.approve", entityType: "payroll_run", entityId: runId, summary: `${run.runNo} approved: net RM ${run.totalNet}, employer cost RM ${run.totalEmployerCost}${je ? ` (${je.entryNo})` : ""}` },
      tx,
    );
    return { entryNo: je?.entryNo ?? null };
  });
}

export const PAY_SCHEMA = z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), bankAccountId: z.string().uuid() });

export async function recordSalaryPayment(userId: string, runId: string, raw: unknown) {
  const input = PAY_SCHEMA.parse(raw);
  return db().transaction(async (tx) => {
    const [run] = await tx.select().from(schema.payrollRuns).where(eq(schema.payrollRuns.id, runId)).for("update").limit(1);
    if (!run) throw new PayrollError("Payroll run not found");
    if (run.status !== "approved") throw new PayrollError(run.status === "paid" ? "Salaries for this run are already recorded as paid" : "Approve the run before recording payment");
    const bank = await bankLedgerCode(tx, input.bankAccountId);
    const net = toSen(run.totalNet);
    const je = await postEntry(tx, {
      date: input.date,
      description: `Salaries paid — ${run.runNo} ${periodLabel(run.periodYear, run.periodMonth)}`,
      sourceType: "payroll_run",
      sourceId: run.id,
      sourceEvent: "payment",
      lines: [
        { account: PAYROLL_ACCOUNTS.salariesPayable, debit: net },
        { account: bank, credit: net },
      ],
      userId,
    });
    await tx.update(schema.payrollRuns).set({ status: "paid", paidAt: new Date(), paidBankAccountId: input.bankAccountId, updatedAt: new Date() }).where(eq(schema.payrollRuns.id, runId));
    if (je) {
      await recordDirectVoucher(tx, {
        kind: "salary",
        payee: `Staff salaries (${run.employeeCount} employee${run.employeeCount === 1 ? "" : "s"})`,
        description: `Net salaries — ${run.runNo} ${periodLabel(run.periodYear, run.periodMonth)}`,
        amountSen: net,
        bankAccountId: input.bankAccountId,
        paidDate: input.date,
        journalEntryId: je.id,
        sourceType: "payroll_salary",
        sourceId: je.id,
        userId,
        approvedBy: run.approvedBy,
        approvedAt: run.approvedAt,
      });
    }
    await tx.update(schema.expenseClaims).set({ status: "paid", paidVia: "payroll", paidAt: new Date() }).where(and(eq(schema.expenseClaims.payrollRunId, runId), eq(schema.expenseClaims.status, "approved")));
    await audit({ userId, action: "payroll.run.pay", entityType: "payroll_run", entityId: runId, summary: `${run.runNo} salaries RM ${run.totalNet} paid on ${input.date}${je ? ` (${je.entryNo})` : ""}` }, tx);
  });
}

export const AGENCIES = {
  epf: { label: "EPF (KWSP)", account: PAYROLL_ACCOUNTS.epf },
  socso: { label: "SOCSO & LINDUNG (PERKESO)", account: PAYROLL_ACCOUNTS.socso },
  eis: { label: "EIS (PERKESO)", account: PAYROLL_ACCOUNTS.eis },
  pcb: { label: "PCB / MTD and CP38 (LHDN)", account: PAYROLL_ACCOUNTS.pcb },
  zakat: { label: "Zakat", account: PAYROLL_ACCOUNTS.zakat },
  hrd: { label: "HRD Corp levy", account: PAYROLL_ACCOUNTS.hrd },
} as const;
export type Agency = keyof typeof AGENCIES;

/** Amount owed to each agency for a run (the credit the accrual put on each payable). */
export async function agencyTotals(tx: DbOrTx, runId: string): Promise<Record<Agency, number>> {
  const [t] = await tx
    .select({
      epf: sql<string>`COALESCE(SUM(${schema.payrollItems.epfEmployee} + ${schema.payrollItems.epfEmployer}),0)`,
      socso: sql<string>`COALESCE(SUM(${schema.payrollItems.socsoEmployee} + ${schema.payrollItems.socsoEmployer} + ${schema.payrollItems.lindungEmployee}),0)`,
      eis: sql<string>`COALESCE(SUM(${schema.payrollItems.eisEmployee} + ${schema.payrollItems.eisEmployer}),0)`,
      pcb: sql<string>`COALESCE(SUM(${schema.payrollItems.pcb}),0)`,
      zakat: sql<string>`COALESCE(SUM(${schema.payrollItems.zakat}),0)`,
      hrd: sql<string>`COALESCE(SUM(${schema.payrollItems.hrdLevy}),0)`,
    })
    .from(schema.payrollItems)
    .where(eq(schema.payrollItems.runId, runId));
  const [cp38] = await tx
    .select({ v: sql<string>`COALESCE(SUM(${schema.payrollItemLines.amount}),0)` })
    .from(schema.payrollItemLines)
    .innerJoin(schema.payrollItems, eq(schema.payrollItems.id, schema.payrollItemLines.itemId))
    .where(and(eq(schema.payrollItems.runId, runId), eq(schema.payrollItemLines.kind, "deduction"), eq(schema.payrollItemLines.accountCode, PAYROLL_ACCOUNTS.pcb)));
  return { epf: toSen(t.epf), socso: toSen(t.socso), eis: toSen(t.eis), pcb: toSen(t.pcb) + toSen(cp38.v), zakat: toSen(t.zakat), hrd: toSen(t.hrd) };
}

export const REMIT_SCHEMA = z.object({
  agency: z.enum(["epf", "socso", "eis", "pcb", "zakat", "hrd"]),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  bankAccountId: z.string().uuid(),
  reference: z.string().trim().max(80).nullish(),
});

export async function recordRemittance(userId: string, runId: string, raw: unknown) {
  const input = REMIT_SCHEMA.parse(raw);
  return db().transaction(async (tx) => {
    const [run] = await tx.select().from(schema.payrollRuns).where(eq(schema.payrollRuns.id, runId)).for("update").limit(1);
    if (!run) throw new PayrollError("Payroll run not found");
    if (run.status !== "approved" && run.status !== "paid") throw new PayrollError("Approve the run before recording remittances");
    if (run.remittances[input.agency]) throw new PayrollError(`${AGENCIES[input.agency].label} is already recorded as paid for this run`);
    const amount = (await agencyTotals(tx, runId))[input.agency];
    if (amount <= 0) throw new PayrollError(`Nothing is owed to ${AGENCIES[input.agency].label} for this run`);
    const bank = await bankLedgerCode(tx, input.bankAccountId);
    const je = await postEntry(tx, {
      date: input.date,
      description: `${AGENCIES[input.agency].label} — ${run.runNo} ${periodLabel(run.periodYear, run.periodMonth)}${input.reference ? ` (ref ${input.reference})` : ""}`,
      sourceType: "payroll_run",
      sourceId: run.id,
      sourceEvent: `remit:${input.agency}`,
      lines: [
        { account: AGENCIES[input.agency].account, debit: amount },
        { account: bank, credit: amount },
      ],
      userId,
    });
    if (je) {
      await recordDirectVoucher(tx, {
        kind: "statutory",
        payee: AGENCIES[input.agency].label,
        description: `${AGENCIES[input.agency].label} — ${run.runNo} ${periodLabel(run.periodYear, run.periodMonth)}`,
        amountSen: amount,
        bankAccountId: input.bankAccountId,
        paidDate: input.date,
        bankReference: input.reference ?? null,
        journalEntryId: je.id,
        sourceType: "payroll_remittance",
        sourceId: je.id,
        userId,
        approvedBy: run.approvedBy,
        approvedAt: run.approvedAt,
      });
    }
    const remittances = { ...run.remittances, [input.agency]: { date: input.date, entryId: je?.id ?? "", reference: input.reference ?? null, amount: fromSen(amount) } };
    await tx.update(schema.payrollRuns).set({ remittances, updatedAt: new Date() }).where(eq(schema.payrollRuns.id, runId));
    await audit({ userId, action: "payroll.run.remit", entityType: "payroll_run", entityId: runId, summary: `${run.runNo} ${AGENCIES[input.agency].label} RM ${fromSen(amount)} paid on ${input.date}` }, tx);
  });
}

export async function voidRun(userId: string, runId: string, reason: string) {
  if (!reason || reason.trim().length < 3) throw new PayrollError("Give a reason for voiding the run");
  return db().transaction(async (tx) => {
    const [run] = await tx.select().from(schema.payrollRuns).where(eq(schema.payrollRuns.id, runId)).for("update").limit(1);
    if (!run) throw new PayrollError("Payroll run not found");
    if (run.status !== "approved") throw new PayrollError(run.status === "paid" ? "Salaries have been paid: correct this run with arrears or deductions in a later month" : `A ${run.status} run cannot be voided`);
    if (Object.keys(run.remittances).length) throw new PayrollError("Statutory remittances are recorded against this run; it can no longer be voided");
    const later = await tx
      .select({ runNo: schema.payrollRuns.runNo })
      .from(schema.payrollRuns)
      .where(and(eq(schema.payrollRuns.periodYear, run.periodYear), sql`${schema.payrollRuns.periodMonth} > ${run.periodMonth}`, inArray(schema.payrollRuns.status, ["approved", "paid"])));
    if (later.length) throw new PayrollError(`Later months (${later.map((l) => l.runNo).join(", ")}) used this run's year-to-date figures; void those first`);
    if (run.journalEntryId) await reverseEntry(tx, run.journalEntryId, monthEnd(run.periodYear, run.periodMonth), userId, `Payroll ${run.runNo} voided: ${reason}`);
    await tx.update(schema.payrollRuns).set({ status: "void", voidReason: reason, updatedAt: new Date() }).where(eq(schema.payrollRuns.id, runId));
    await tx.update(schema.expenseClaims).set({ payrollRunId: null }).where(and(eq(schema.expenseClaims.payrollRunId, runId), eq(schema.expenseClaims.status, "approved")));
    await audit({ userId, action: "payroll.run.void", entityType: "payroll_run", entityId: runId, summary: `${run.runNo}: ${reason}` }, tx);
  });
}

export async function deleteDraftRun(userId: string, runId: string) {
  return db().transaction(async (tx) => {
    const run = await lockDraft(tx, runId);
    await tx.update(schema.expenseClaims).set({ payrollRunId: null }).where(eq(schema.expenseClaims.payrollRunId, runId));
    await tx.delete(schema.payrollRuns).where(eq(schema.payrollRuns.id, runId));
    await audit({ userId, action: "payroll.run.delete", entityType: "payroll_run", entityId: runId, summary: `${run.runNo} draft deleted` }, tx);
  });
}

/* ───────────── Statutory rule sets ───────────── */

export const RULE_SET_SCHEMA = z.object({
  name: z.string().trim().min(3).max(120),
  effectiveFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  /** The rules object, or its JSON text from the editor. */
  rules: z.unknown().transform((v, ctx) => {
    if (typeof v !== "string") return v;
    try {
      return JSON.parse(v) as unknown;
    } catch (e) {
      ctx.addIssue({ code: "custom", message: `Not valid JSON: ${(e as Error).message}` });
      return z.NEVER;
    }
  }),
  sources: z.string().trim().max(20_000).nullish(),
});

export async function createRuleSet(userId: string, raw: unknown) {
  const input = RULE_SET_SCHEMA.parse(raw);
  const rules = parseRules(input.rules);
  return db().transaction(async (tx) => {
    const [row] = await tx
      .insert(schema.statutoryRuleSets)
      .values({ name: input.name, effectiveFrom: input.effectiveFrom, rules, sources: input.sources ?? null, createdBy: userId })
      .returning({ id: schema.statutoryRuleSets.id });
    await audit({ userId, action: "payroll.rules.create", entityType: "statutory_rule_set", entityId: row.id, summary: `${input.name} effective ${input.effectiveFrom}` }, tx);
    return row;
  });
}

async function assertRuleSetUnused(tx: DbOrTx, id: string) {
  const [used] = await tx
    .select({ runNo: schema.payrollRuns.runNo })
    .from(schema.payrollRuns)
    .where(and(eq(schema.payrollRuns.ruleSetId, id), inArray(schema.payrollRuns.status, ["approved", "paid"])))
    .limit(1);
  return used?.runNo ?? null;
}

/** Editing a rule set always returns it to draft: it must be verified again. Approved runs keep their own copy. */
export async function updateRuleSet(userId: string, id: string, raw: unknown) {
  const input = RULE_SET_SCHEMA.parse(raw);
  const rules = parseRules(input.rules);
  return db().transaction(async (tx) => {
    const [before] = await tx.select().from(schema.statutoryRuleSets).where(eq(schema.statutoryRuleSets.id, id)).for("update").limit(1);
    if (!before) throw new PayrollError("Rule set not found");
    const usedBy = await assertRuleSetUnused(tx, id);
    if (usedBy && input.effectiveFrom !== before.effectiveFrom) throw new PayrollError(`${usedBy} was approved with this rule set; its effective date can no longer change. Create a new rule set instead.`);
    await tx
      .update(schema.statutoryRuleSets)
      .set({ name: input.name, effectiveFrom: input.effectiveFrom, rules, sources: input.sources ?? null, status: "draft", verifiedBy: null, verifiedAt: null, verificationNote: null, updatedAt: new Date() })
      .where(eq(schema.statutoryRuleSets.id, id));
    await audit({ userId, action: "payroll.rules.update", entityType: "statutory_rule_set", entityId: id, summary: `${input.name}: edited (verification cleared)`, before: { status: before.status } }, tx);
  });
}

export async function verifyRuleSet(userId: string, id: string, note: string) {
  if (!note || note.trim().length < 10) throw new PayrollError("Record what you checked it against (documents and their dates)");
  return db().transaction(async (tx) => {
    const [rs] = await tx.select().from(schema.statutoryRuleSets).where(eq(schema.statutoryRuleSets.id, id)).for("update").limit(1);
    if (!rs) throw new PayrollError("Rule set not found");
    if ((await preparedBy(tx, "statutory_rule_set", rs.id, [...PREPARING_ACTIONS.statutory_rule_set], [rs.createdBy])).has(userId)) {
      throw new PayrollError("You created or changed this rule set, so someone else must verify it against the official documents");
    }
    const rules = parseRules(rs.rules);
    const generated = [rules.socso, rules.eis, rules.lindung].filter((t) => t.tableOrigin === "generated").length;
    await tx.update(schema.statutoryRuleSets).set({ status: "verified", verifiedBy: userId, verifiedAt: new Date(), verificationNote: note.trim() }).where(eq(schema.statutoryRuleSets.id, id));
    await audit(
      { userId, action: "payroll.rules.verify", entityType: "statutory_rule_set", entityId: id, summary: `${rs.name} verified${generated ? ` (${generated} contribution table(s) still generated, not imported)` : ""}: ${note.trim()}` },
      tx,
    );
  });
}

export async function deleteRuleSet(userId: string, id: string) {
  return db().transaction(async (tx) => {
    const [any] = await tx.select({ runNo: schema.payrollRuns.runNo }).from(schema.payrollRuns).where(eq(schema.payrollRuns.ruleSetId, id)).limit(1);
    if (any) throw new PayrollError(`${any.runNo} uses this rule set`);
    const [rs] = await tx.delete(schema.statutoryRuleSets).where(eq(schema.statutoryRuleSets.id, id)).returning();
    if (!rs) throw new PayrollError("Rule set not found");
    await audit({ userId, action: "payroll.rules.delete", entityType: "statutory_rule_set", entityId: id, summary: rs.name }, tx);
  });
}

/**
 * Replaces one contribution table (SOCSO, EIS or LINDUNG) from CSV copied out of the official PERKESO
 * schedule. Columns: upper wage limit of each band, then the amounts in the order shown.
 */
export function parseContributionTable(kind: "socso" | "eis" | "lindung", text: string) {
  const cols = kind === "socso" ? ["upTo", "employer1", "employee1", "employer2"] : kind === "eis" ? ["upTo", "employer", "employee"] : ["upTo", "employee"];
  const rows: Record<string, number>[] = [];
  const errors: string[] = [];
  text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !/^[a-z]/i.test(l))
    .forEach((line, i) => {
      const parts = line.split(/[,;\t]/).map((p) => Number(p.replace(/[^\d.\-]/g, "")));
      if (parts.length < cols.length || parts.slice(0, cols.length).some((n) => !Number.isFinite(n) || n < 0)) errors.push(`Row ${i + 1}: expected ${cols.join(", ")}`);
      else rows.push(Object.fromEntries(cols.map((c, j) => [c, parts[j]])));
    });
  if (errors.length) throw new PayrollError(errors.slice(0, 5).join("; "));
  if (rows.length < 5) throw new PayrollError("The table has too few rows; paste the whole schedule");
  const sorted = [...rows].sort((a, b) => a.upTo - b.upTo);
  for (let i = 1; i < sorted.length; i++) if (sorted[i].upTo === sorted[i - 1].upTo) throw new PayrollError(`Two rows share the upper limit RM${sorted[i].upTo}`);
  return sorted;
}

export async function importContributionTable(userId: string, id: string, kind: "socso" | "eis" | "lindung", text: string) {
  const table = parseContributionTable(kind, text);
  return db().transaction(async (tx) => {
    const [rs] = await tx.select().from(schema.statutoryRuleSets).where(eq(schema.statutoryRuleSets.id, id)).for("update").limit(1);
    if (!rs) throw new PayrollError("Rule set not found");
    const rules = parseRules(rs.rules);
    const next = { ...rules, [kind]: { ...rules[kind], table, tableOrigin: "imported" } };
    const valid = parseRules(next);
    await tx
      .update(schema.statutoryRuleSets)
      .set({ rules: valid, status: "draft", verifiedBy: null, verifiedAt: null, verificationNote: null, updatedAt: new Date() })
      .where(eq(schema.statutoryRuleSets.id, id));
    await audit({ userId, action: "payroll.rules.import_table", entityType: "statutory_rule_set", entityId: id, summary: `${rs.name}: ${kind.toUpperCase()} table imported (${table.length} bands); verification cleared` }, tx);
    return { rows: table.length };
  });
}

/* ───────────── Pay item types ───────────── */

export const PAY_ITEM_TYPE_SCHEMA = z.object({
  code: z.string().trim().min(2).max(20).regex(/^[A-Z0-9_]+$/i).transform((v) => v.toUpperCase()),
  name: z.string().trim().min(2).max(80),
  kind: z.enum(["earning", "deduction", "relief"]),
  epf: z.boolean().default(false),
  socso: z.boolean().default(false),
  eis: z.boolean().default(false),
  hrd: z.boolean().default(false),
  pcb: z.enum(["normal", "additional", "exempt"]).default("normal"),
  accountCode: z.string().trim().min(1).max(10),
  isActive: z.boolean().default(true),
  note: z.string().trim().max(300).nullish(),
});

export async function savePayItemType(userId: string, id: string | null, raw: unknown) {
  const input = PAY_ITEM_TYPE_SCHEMA.parse(raw);
  return db().transaction(async (tx) => {
    if (input.kind !== "relief") {
      const [acc] = await tx.select({ id: schema.accounts.id }).from(schema.accounts).where(eq(schema.accounts.code, input.accountCode)).limit(1);
      if (!acc) throw new PayrollError(`Account ${input.accountCode} does not exist in the chart of accounts`);
    }
    let rowId = id;
    if (id) {
      const [cur] = await tx.select().from(schema.payItemTypes).where(eq(schema.payItemTypes.id, id)).limit(1);
      if (!cur) throw new PayrollError("Pay item not found");
      if (cur.isSystem && (cur.code !== input.code || cur.kind !== input.kind)) throw new PayrollError("The code and kind of a system pay item cannot change");
      await tx.update(schema.payItemTypes).set({ ...input, note: input.note ?? null }).where(eq(schema.payItemTypes.id, id));
    } else {
      const [row] = await tx.insert(schema.payItemTypes).values({ ...input, note: input.note ?? null }).returning({ id: schema.payItemTypes.id });
      rowId = row.id;
    }
    await audit({ userId, action: id ? "payroll.item_type.update" : "payroll.item_type.create", entityType: "pay_item_type", entityId: rowId, summary: `${input.code} ${input.name}`, after: input }, tx);
    return { id: rowId };
  });
}
