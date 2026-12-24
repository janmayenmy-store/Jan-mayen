/** Read models for the HR & Payroll screens. */
import { and, asc, desc, eq, ilike, inArray, isNull, or, sql, type SQL } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { likeTerm } from "@/lib/page";
import { localDate } from "@/lib/dates";
import { CONTROL_ACCOUNTS } from "@/lib/db/seed-data";
import { activeExpenseCategoryOptions } from "./expense-categories";

export async function listEmployees(f: { q?: string; status?: string }) {
  const conds: SQL[] = [];
  if (f.status && f.status !== "all") conds.push(eq(schema.employees.status, f.status as "active"));
  else if (!f.status) conds.push(eq(schema.employees.status, "active"));
  if (f.q) {
    const t = likeTerm(f.q);
    conds.push(or(ilike(schema.employees.fullName, t), ilike(schema.employees.employeeNo, t), ilike(schema.employees.department, t), ilike(schema.employees.position, t), ilike(schema.employees.identityLast4, t))!);
  }
  return db()
    .select({
      id: schema.employees.id,
      employeeNo: schema.employees.employeeNo,
      fullName: schema.employees.fullName,
      department: schema.employees.department,
      position: schema.employees.position,
      employmentType: schema.employees.employmentType,
      status: schema.employees.status,
      hireDate: schema.employees.hireDate,
      terminationDate: schema.employees.terminationDate,
      basicSalary: schema.employees.basicSalary,
      residency: schema.employees.residency,
      dateOfBirth: schema.employees.dateOfBirth,
      userEmail: schema.users.email,
    })
    .from(schema.employees)
    .leftJoin(schema.users, eq(schema.users.id, schema.employees.userId))
    .where(conds.length ? and(...conds) : undefined)
    .orderBy(asc(schema.employees.employeeNo));
}

export async function hrOverview() {
  const today = localDate();
  const [counts] = await db()
    .select({
      active: sql<number>`count(*) FILTER (WHERE ${schema.employees.status} = 'active')::int`,
      basic: sql<string>`COALESCE(SUM(${schema.employees.basicSalary}) FILTER (WHERE ${schema.employees.status} = 'active'), 0)`,
      missingDob: sql<number>`count(*) FILTER (WHERE ${schema.employees.status} = 'active' AND ${schema.employees.dateOfBirth} IS NULL)::int`,
    })
    .from(schema.employees);
  const [onLeave] = await db()
    .select({ n: sql<number>`count(DISTINCT ${schema.leaveRequests.employeeId})::int` })
    .from(schema.leaveRequests)
    .where(and(eq(schema.leaveRequests.status, "approved"), sql`${schema.leaveRequests.startDate} <= ${today}`, sql`${schema.leaveRequests.endDate} >= ${today}`));
  const [pendingLeave] = await db().select({ n: sql<number>`count(*)::int` }).from(schema.leaveRequests).where(eq(schema.leaveRequests.status, "pending"));
  const [pendingClaims] = await db().select({ n: sql<number>`count(*)::int` }).from(schema.expenseClaims).where(eq(schema.expenseClaims.status, "submitted"));
  return { active: counts.active, basic: counts.basic, missingDob: counts.missingDob, onLeave: onLeave.n, pendingLeave: pendingLeave.n, pendingClaims: pendingClaims.n };
}

export async function employeeOptions(opts: { activeOnly?: boolean } = {}) {
  return db()
    .select({ id: schema.employees.id, label: sql<string>`${schema.employees.fullName} || ' (' || ${schema.employees.employeeNo} || ')'`, gender: schema.employees.gender })
    .from(schema.employees)
    .where(opts.activeOnly === false ? undefined : eq(schema.employees.status, "active"))
    .orderBy(asc(schema.employees.fullName));
}

export async function userOptions(exceptEmployeeId?: string) {
  const rows = await db()
    .select({ id: schema.users.id, name: schema.users.name, email: schema.users.email, linkedTo: schema.employees.id })
    .from(schema.users)
    .leftJoin(schema.employees, eq(schema.employees.userId, schema.users.id))
    .where(eq(schema.users.isActive, true))
    .orderBy(asc(schema.users.name));
  return rows.filter((r) => !r.linkedTo || r.linkedTo === exceptEmployeeId).map((r) => ({ value: r.id, label: `${r.name} — ${r.email}` }));
}

export const leaveTypeOptions = () => db().select().from(schema.leaveTypes).where(eq(schema.leaveTypes.isActive, true)).orderBy(asc(schema.leaveTypes.sortOrder), asc(schema.leaveTypes.name));
export const payItemTypes = () => db().select().from(schema.payItemTypes).orderBy(asc(schema.payItemTypes.kind), asc(schema.payItemTypes.name));
/** Categories staff can claim: active ones, without those that settle supplier stock. */
export const expenseCategoryOptions = async () =>
  (await activeExpenseCategoryOptions()).filter((c) => !CONTROL_ACCOUNTS.includes(c.label.slice(0, 4))).map(({ value, label }) => ({ value, label }));
export const bankOptions = () => db().select({ value: schema.bankAccounts.id, label: schema.bankAccounts.name }).from(schema.bankAccounts).where(eq(schema.bankAccounts.isActive, true)).orderBy(asc(schema.bankAccounts.name));

export async function listLeave(f: { status?: string; employeeId?: string; year?: number; limit?: number }) {
  const conds: SQL[] = [];
  if (f.status && f.status !== "all") conds.push(eq(schema.leaveRequests.status, f.status as "pending"));
  if (f.employeeId) conds.push(eq(schema.leaveRequests.employeeId, f.employeeId));
  if (f.year) conds.push(sql`EXTRACT(YEAR FROM ${schema.leaveRequests.startDate}) = ${f.year}`);
  return db()
    .select({
      id: schema.leaveRequests.id,
      employeeId: schema.leaveRequests.employeeId,
      employee: schema.employees.fullName,
      employeeNo: schema.employees.employeeNo,
      employeeUserId: schema.employees.userId,
      type: schema.leaveTypes.name,
      paid: schema.leaveTypes.paid,
      startDate: schema.leaveRequests.startDate,
      endDate: schema.leaveRequests.endDate,
      halfDay: schema.leaveRequests.halfDay,
      days: schema.leaveRequests.days,
      reason: schema.leaveRequests.reason,
      status: schema.leaveRequests.status,
      decisionNote: schema.leaveRequests.decisionNote,
      createdAt: schema.leaveRequests.createdAt,
      createdBy: schema.leaveRequests.createdBy,
    })
    .from(schema.leaveRequests)
    .innerJoin(schema.employees, eq(schema.employees.id, schema.leaveRequests.employeeId))
    .innerJoin(schema.leaveTypes, eq(schema.leaveTypes.id, schema.leaveRequests.leaveTypeId))
    .where(conds.length ? and(...conds) : undefined)
    .orderBy(desc(schema.leaveRequests.startDate))
    .limit(f.limit ?? 300);
}

export async function listClaims(f: { status?: string; employeeId?: string; limit?: number }) {
  const conds: SQL[] = [];
  if (f.status && f.status !== "all") conds.push(eq(schema.expenseClaims.status, f.status as "submitted"));
  if (f.employeeId) conds.push(eq(schema.expenseClaims.employeeId, f.employeeId));
  return db()
    .select({
      id: schema.expenseClaims.id,
      claimNo: schema.expenseClaims.claimNo,
      employeeId: schema.expenseClaims.employeeId,
      employee: schema.employees.fullName,
      employeeUserId: schema.employees.userId,
      expenseDate: schema.expenseClaims.expenseDate,
      category: schema.expenseCategories.name,
      description: schema.expenseClaims.description,
      amount: schema.expenseClaims.amount,
      receiptRef: schema.expenseClaims.receiptRef,
      status: schema.expenseClaims.status,
      paidVia: schema.expenseClaims.paidVia,
      payrollRunId: schema.expenseClaims.payrollRunId,
      runNo: schema.payrollRuns.runNo,
      runStatus: schema.payrollRuns.status,
      decisionNote: schema.expenseClaims.decisionNote,
      createdBy: schema.expenseClaims.createdBy,
    })
    .from(schema.expenseClaims)
    .innerJoin(schema.employees, eq(schema.employees.id, schema.expenseClaims.employeeId))
    .innerJoin(schema.expenseCategories, eq(schema.expenseCategories.id, schema.expenseClaims.categoryId))
    .leftJoin(schema.payrollRuns, eq(schema.payrollRuns.id, schema.expenseClaims.payrollRunId))
    .where(conds.length ? and(...conds) : undefined)
    .orderBy(desc(schema.expenseClaims.expenseDate), desc(schema.expenseClaims.claimNo))
    .limit(f.limit ?? 300);
}

/** Approved claims that can still be paid directly (not reserved by a payroll run). */
export const directPayableClaims = () =>
  db()
    .select({ value: schema.expenseClaims.id, label: sql<string>`${schema.expenseClaims.claimNo} || ' — ' || ${schema.employees.fullName} || ' — RM ' || ${schema.expenseClaims.amount}` })
    .from(schema.expenseClaims)
    .innerJoin(schema.employees, eq(schema.employees.id, schema.expenseClaims.employeeId))
    .where(and(eq(schema.expenseClaims.status, "approved"), isNull(schema.expenseClaims.payrollRunId)))
    .orderBy(asc(schema.expenseClaims.claimNo));

export const listRuns = () => db().select().from(schema.payrollRuns).orderBy(desc(schema.payrollRuns.periodYear), desc(schema.payrollRuns.periodMonth), desc(schema.payrollRuns.createdAt)).limit(120);

export async function runItems(runId: string) {
  return db().select().from(schema.payrollItems).where(eq(schema.payrollItems.runId, runId)).orderBy(sql`${schema.payrollItems.profile}->>'employeeNo'`);
}

export const ruleSets = () => db().select().from(schema.statutoryRuleSets).orderBy(desc(schema.statutoryRuleSets.effectiveFrom));
export const holidays = (year?: number) =>
  db()
    .select()
    .from(schema.publicHolidays)
    .where(year ? sql`EXTRACT(YEAR FROM ${schema.publicHolidays.holidayDate}) = ${year}` : undefined)
    .orderBy(asc(schema.publicHolidays.holidayDate));

/** Payslips for one employee from approved or paid runs (or all statuses for payroll staff). */
export async function employeePayslips(employeeId: string, opts: { includeDraft?: boolean } = {}) {
  return db()
    .select({
      itemId: schema.payrollItems.id,
      runId: schema.payrollRuns.id,
      runNo: schema.payrollRuns.runNo,
      year: schema.payrollRuns.periodYear,
      month: schema.payrollRuns.periodMonth,
      status: schema.payrollRuns.status,
      payDate: schema.payrollRuns.payDate,
      gross: schema.payrollItems.grossPay,
      net: schema.payrollItems.netPay,
      pcb: schema.payrollItems.pcb,
    })
    .from(schema.payrollItems)
    .innerJoin(schema.payrollRuns, eq(schema.payrollRuns.id, schema.payrollItems.runId))
    .where(and(eq(schema.payrollItems.employeeId, employeeId), inArray(schema.payrollRuns.status, opts.includeDraft ? ["draft", "approved", "paid"] : ["approved", "paid"])))
    .orderBy(desc(schema.payrollRuns.periodYear), desc(schema.payrollRuns.periodMonth));
}

export async function recurringItems(employeeId: string) {
  return db()
    .select({ id: schema.employeeRecurringItems.id, name: schema.payItemTypes.name, kind: schema.payItemTypes.kind, description: schema.employeeRecurringItems.description, amount: schema.employeeRecurringItems.amount, startDate: schema.employeeRecurringItems.startDate, endDate: schema.employeeRecurringItems.endDate })
    .from(schema.employeeRecurringItems)
    .innerJoin(schema.payItemTypes, eq(schema.payItemTypes.id, schema.employeeRecurringItems.itemTypeId))
    .where(eq(schema.employeeRecurringItems.employeeId, employeeId))
    .orderBy(asc(schema.payItemTypes.name));
}

export async function leaveAdjustments(employeeId: string, year: number) {
  return db()
    .select({ id: schema.leaveAdjustments.id, type: schema.leaveTypes.name, days: schema.leaveAdjustments.days, reason: schema.leaveAdjustments.reason, createdAt: schema.leaveAdjustments.createdAt })
    .from(schema.leaveAdjustments)
    .innerJoin(schema.leaveTypes, eq(schema.leaveTypes.id, schema.leaveAdjustments.leaveTypeId))
    .where(and(eq(schema.leaveAdjustments.employeeId, employeeId), eq(schema.leaveAdjustments.year, year)))
    .orderBy(desc(schema.leaveAdjustments.createdAt));
}

/** Years that have approved payroll for an employee (for EA statements). */
export async function payrollYears(employeeId?: string) {
  const rows = await db()
    .selectDistinct({ y: schema.payrollRuns.periodYear })
    .from(schema.payrollRuns)
    .innerJoin(schema.payrollItems, eq(schema.payrollItems.runId, schema.payrollRuns.id))
    .where(and(inArray(schema.payrollRuns.status, ["approved", "paid"]), employeeId ? eq(schema.payrollItems.employeeId, employeeId) : undefined))
    .orderBy(desc(schema.payrollRuns.periodYear));
  return rows.map((r) => r.y);
}
