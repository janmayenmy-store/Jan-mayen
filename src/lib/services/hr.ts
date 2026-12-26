/**
 * HR: employee records (sensitive identifiers encrypted at rest), recurring pay items, leave
 * (entitlements, requests, approvals, balances), public holidays and expense claims.
 *
 * Nothing here invents data: entitlements come from leave-type settings, holidays are entered by the
 * company, and balances are entitlement + recorded adjustments − approved leave.
 */
import { and, asc, desc, eq, gte, inArray, lte, ne, sql } from "drizzle-orm";
import { z } from "zod";
import { db, schema, type DbOrTx } from "@/lib/db";
import { CONTROL_ACCOUNTS } from "@/lib/db/seed-data";
import { audit } from "@/lib/audit";
import { decryptJson, encryptJson } from "@/lib/crypto";
import { DomainError } from "@/lib/errors";
import { localDate } from "@/lib/dates";
import { fromSen, toSen } from "@/lib/money";
import { nextNumber } from "@/lib/sequences";
import { getSettings } from "@/lib/settings";
import { notify } from "@/lib/notifications";
import { fixedAssetCodes, postEntry, reverseEntry } from "./ledger";
import { countLeaveDays, leaveEntitlement } from "./payroll/statutory";
import { consumeDraft } from "./drafts";
import { recordDirectVoucher } from "./voucher-records";

export class HrError extends DomainError {}

/* ───────────────────────────── Employees ───────────────────────────── */

export const PII_SCHEMA = z.object({
  identityType: z.enum(["mykad", "passport", "other"]).default("mykad"),
  identityNo: z.string().trim().max(40).default(""),
  taxNo: z.string().trim().max(30).default(""),
  epfNo: z.string().trim().max(30).default(""),
  socsoNo: z.string().trim().max(30).default(""),
  bankName: z.string().trim().max(80).default(""),
  bankAccountNo: z.string().trim().max(40).default(""),
  bankAccountName: z.string().trim().max(120).default(""),
  address: z.string().trim().max(400).default(""),
  personalEmail: z.string().trim().max(200).default(""),
  emergencyContact: z.string().trim().max(200).default(""),
});
export type EmployeePii = z.infer<typeof PII_SCHEMA>;

const optDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .nullish()
  .or(z.literal("").transform(() => null));
const optText = (max = 200) =>
  z
    .string()
    .trim()
    .max(max)
    .nullish()
    .transform((v) => (v ? v : null));
const rate = z.number().min(0).max(100).nullish();
/** Blank number inputs arrive as null; treat them as zero. */
const num0 = (max: number) =>
  z
    .number()
    .min(0)
    .max(max)
    .nullish()
    .transform((v) => v ?? 0);

export const EMPLOYEE_SCHEMA = z.object({
  fullName: z.string().trim().min(2).max(160),
  preferredName: optText(80),
  userId: z.string().uuid().nullish().or(z.literal("").transform(() => null)),
  workEmail: optText(200),
  phone: optText(40),
  department: optText(80),
  position: optText(120),
  employmentType: z.enum(["permanent", "contract", "part_time", "intern"]).default("permanent"),
  hireDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD"),
  confirmationDate: optDate,
  dateOfBirth: optDate,
  gender: z.enum(["female", "male"]).nullish().or(z.literal("").transform(() => null)),
  residency: z.enum(["citizen", "permanent_resident", "foreign"]).default("citizen"),
  basicSalary: z.number().min(0).max(1_000_000),
  paymentMethod: z.enum(["bank_transfer", "cash", "cheque"]).default("bank_transfer"),
  epfEnabled: z.boolean().default(true),
  epfEmployeeRate: rate,
  epfEmployerRate: rate,
  socsoEnabled: z.boolean().default(true),
  socsoCategory: z.enum(["auto", "first", "second"]).default("auto"),
  eisEnabled: z.boolean().default(true),
  lindungEnabled: z.boolean().default(true),
  hrdEnabled: z.boolean().default(true),
  pcbEnabled: z.boolean().default(true),
  taxResident: z.boolean().default(true),
  pcbCategory: z.coerce
    .number()
    .int()
    .min(1)
    .max(3)
    .default(1)
    .transform((v) => v as 1 | 2 | 3),
  childReliefUnits: num0(60).pipe(z.number().int()),
  disabled: z.boolean().default(false),
  spouseDisabled: z.boolean().default(false),
  zakatMonthly: num0(100_000),
  tp3Year: z.number().int().min(2000).max(2100).nullish(),
  tp3Gross: num0(10_000_000),
  tp3Epf: num0(1_000_000),
  tp3Pcb: num0(1_000_000),
  tp3Zakat: num0(1_000_000),
  notes: optText(2000),
  pii: PII_SCHEMA.partial().optional(),
});
export type EmployeeInput = z.infer<typeof EMPLOYEE_SCHEMA>;

export function decryptPii(payload: string | null | undefined): EmployeePii {
  if (!payload) return PII_SCHEMA.parse({});
  return PII_SCHEMA.parse(decryptJson(payload));
}

const last4 = (v: string) => (v ? v.replace(/[\s-]/g, "").slice(-4) : null);

function columns(input: EmployeeInput) {
  const { pii: _pii, ...rest } = input;
  return {
    ...rest,
    userId: rest.userId || null,
    gender: rest.gender || null,
    basicSalary: fromSen(toSen(rest.basicSalary)),
    epfEmployeeRate: rest.epfEmployeeRate == null ? null : String(rest.epfEmployeeRate),
    epfEmployerRate: rest.epfEmployerRate == null ? null : String(rest.epfEmployerRate),
    zakatMonthly: fromSen(toSen(rest.zakatMonthly)),
    tp3Year: rest.tp3Year ?? null,
    tp3Gross: fromSen(toSen(rest.tp3Gross)),
    tp3Epf: fromSen(toSen(rest.tp3Epf)),
    tp3Pcb: fromSen(toSen(rest.tp3Pcb)),
    tp3Zakat: fromSen(toSen(rest.tp3Zakat)),
  };
}

function validateEmployee(input: EmployeeInput) {
  if (input.dateOfBirth && input.dateOfBirth >= input.hireDate) throw new HrError("Date of birth must be before the hire date");
  if (input.confirmationDate && input.confirmationDate < input.hireDate) throw new HrError("Confirmation date cannot be before the hire date");
  if (input.residency === "foreign" && input.eisEnabled) throw new HrError("EIS does not cover non-citizen employees; untick EIS");
}

async function assertUserLink(tx: DbOrTx, userId: string | null | undefined, employeeId?: string) {
  if (!userId) return;
  const [u] = await tx.select({ id: schema.users.id }).from(schema.users).where(eq(schema.users.id, userId)).limit(1);
  if (!u) throw new HrError("The selected login does not exist");
  const [taken] = await tx.select({ id: schema.employees.id, name: schema.employees.fullName }).from(schema.employees).where(eq(schema.employees.userId, userId)).limit(1);
  if (taken && taken.id !== employeeId) throw new HrError(`That login is already linked to ${taken.name}`);
}

export async function createEmployee(userId: string, raw: unknown) {
  const input = EMPLOYEE_SCHEMA.parse(raw);
  validateEmployee(input);
  return db().transaction(async (tx) => {
    await assertUserLink(tx, input.userId);
    const pii = PII_SCHEMA.parse(input.pii ?? {});
    const employeeNo = await nextNumber(tx, "EMP", { yearly: false, pad: 4 });
    const [emp] = await tx
      .insert(schema.employees)
      .values({ ...columns(input), employeeNo, pii: encryptJson(pii), identityLast4: last4(pii.identityNo) })
      .returning({ id: schema.employees.id });
    await audit({ userId, action: "hr.employee.create", entityType: "employee", entityId: emp.id, summary: `${employeeNo} ${input.fullName}`, after: { ...columns(input), pii: "[encrypted]" } }, tx);
    return { id: emp.id, employeeNo };
  });
}

export async function updateEmployee(userId: string, id: string, raw: unknown, opts: { canEditPii: boolean }) {
  const input = EMPLOYEE_SCHEMA.parse(raw);
  validateEmployee(input);
  return db().transaction(async (tx) => {
    const [before] = await tx.select().from(schema.employees).where(eq(schema.employees.id, id)).for("update").limit(1);
    if (!before) throw new HrError("Employee not found");
    await assertUserLink(tx, input.userId, id);
    const set: Partial<typeof schema.employees.$inferInsert> = { ...columns(input), updatedAt: new Date() };
    let piiChanged: string[] = [];
    if (input.pii && opts.canEditPii) {
      const current = decryptPii(before.pii);
      const next = PII_SCHEMA.parse({ ...current, ...input.pii });
      piiChanged = (Object.keys(next) as (keyof EmployeePii)[]).filter((k) => next[k] !== current[k]);
      set.pii = encryptJson(next);
      set.identityLast4 = last4(next.identityNo);
    }
    await tx.update(schema.employees).set(set).where(eq(schema.employees.id, id));
    const { pii: _p, ...beforeCols } = before;
    await audit(
      {
        userId,
        action: "hr.employee.update",
        entityType: "employee",
        entityId: id,
        summary: `${before.employeeNo} ${input.fullName}${piiChanged.length ? ` (sensitive fields changed: ${piiChanged.join(", ")})` : ""}`,
        before: beforeCols,
        after: columns(input),
      },
      tx,
    );
  });
}

export async function setEmployeeStatus(userId: string, id: string, input: { status: "active" | "resigned" | "terminated" | "retired"; terminationDate?: string | null; reason?: string | null }) {
  return db().transaction(async (tx) => {
    const [emp] = await tx.select().from(schema.employees).where(eq(schema.employees.id, id)).limit(1);
    if (!emp) throw new HrError("Employee not found");
    if (input.status !== "active") {
      if (!input.terminationDate) throw new HrError("Enter the last day of employment");
      if (input.terminationDate < emp.hireDate) throw new HrError("The last day cannot be before the hire date");
    }
    await tx
      .update(schema.employees)
      .set({
        status: input.status,
        terminationDate: input.status === "active" ? null : input.terminationDate!,
        terminationReason: input.status === "active" ? null : (input.reason ?? null),
        updatedAt: new Date(),
      })
      .where(eq(schema.employees.id, id));
    await audit({ userId, action: "hr.employee.status", entityType: "employee", entityId: id, summary: `${emp.employeeNo} → ${input.status}${input.terminationDate ? ` (last day ${input.terminationDate})` : ""}` }, tx);
  });
}

/** Decrypts an employee's sensitive identifiers. Every read is written to the audit trail. */
export async function readEmployeePii(userId: string, id: string, client?: { ip: string | null; userAgent: string | null }) {
  const [emp] = await db().select({ pii: schema.employees.pii, no: schema.employees.employeeNo }).from(schema.employees).where(eq(schema.employees.id, id)).limit(1);
  if (!emp) throw new HrError("Employee not found");
  await audit({ userId, action: "hr.employee.pii_view", entityType: "employee", entityId: id, summary: `Viewed sensitive details of ${emp.no}`, ip: client?.ip, userAgent: client?.userAgent });
  return decryptPii(emp.pii);
}

export async function employeeForUser(userId: string) {
  const [emp] = await db().select().from(schema.employees).where(eq(schema.employees.userId, userId)).limit(1);
  return emp ?? null;
}

/* ───────────────────────────── Recurring pay items ───────────────────────────── */

export const RECURRING_SCHEMA = z.object({
  itemTypeId: z.string().uuid(),
  description: optText(200),
  amount: z.number().positive().max(1_000_000),
  startDate: optDate,
  endDate: optDate,
});

export async function addRecurringItem(userId: string, employeeId: string, raw: unknown) {
  const input = RECURRING_SCHEMA.parse(raw);
  if (input.startDate && input.endDate && input.endDate < input.startDate) throw new HrError("End date cannot be before the start date");
  return db().transaction(async (tx) => {
    const [type] = await tx.select().from(schema.payItemTypes).where(eq(schema.payItemTypes.id, input.itemTypeId)).limit(1);
    if (!type || !type.isActive) throw new HrError("Pay item not found");
    if (["BASIC", "UNPAID", "REIMBURSE"].includes(type.code)) throw new HrError(`${type.name} is calculated automatically`);
    const [row] = await tx
      .insert(schema.employeeRecurringItems)
      .values({ employeeId, itemTypeId: type.id, description: input.description, amount: fromSen(toSen(input.amount)), startDate: input.startDate ?? null, endDate: input.endDate ?? null })
      .returning({ id: schema.employeeRecurringItems.id });
    await audit({ userId, action: "hr.recurring_item.add", entityType: "employee", entityId: employeeId, summary: `${type.name} RM ${input.amount.toFixed(2)} a month` }, tx);
    return row;
  });
}

export async function removeRecurringItem(userId: string, employeeId: string, itemId: string) {
  await db().transaction(async (tx) => {
    const [row] = await tx
      .delete(schema.employeeRecurringItems)
      .where(and(eq(schema.employeeRecurringItems.id, itemId), eq(schema.employeeRecurringItems.employeeId, employeeId)))
      .returning();
    if (!row) throw new HrError("Recurring item not found");
    await audit({ userId, action: "hr.recurring_item.remove", entityType: "employee", entityId: employeeId, summary: `Removed recurring item RM ${row.amount}`, before: row }, tx);
  });
}

/* ───────────────────────────── Public holidays & working days ───────────────────────────── */

export async function workCalendar(tx: DbOrTx = db()) {
  const s = await getSettings("hr", tx);
  const rows = await tx.select({ d: schema.publicHolidays.holidayDate }).from(schema.publicHolidays);
  return { workDays: s.workDays, holidays: new Set(rows.map((r) => r.d)) };
}

/** Adds holidays from lines of "YYYY-MM-DD, Name". Existing dates are renamed, not duplicated. */
export async function addHolidays(userId: string, text: string) {
  const rows: { holidayDate: string; name: string }[] = [];
  const errors: string[] = [];
  text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .forEach((line, i) => {
      const m = line.match(/^(\d{4}-\d{2}-\d{2})\s*[,;\t]\s*(.+)$/);
      if (!m || Number.isNaN(Date.parse(m[1]))) errors.push(`Line ${i + 1}: use "YYYY-MM-DD, Holiday name"`);
      else rows.push({ holidayDate: m[1], name: m[2].slice(0, 120) });
    });
  if (errors.length) throw new HrError(errors.slice(0, 5).join("; "));
  if (!rows.length) throw new HrError("Enter at least one holiday");
  await db().transaction(async (tx) => {
    for (const r of rows) await tx.insert(schema.publicHolidays).values(r).onConflictDoUpdate({ target: schema.publicHolidays.holidayDate, set: { name: r.name } });
    await audit({ userId, action: "hr.holidays.add", entityType: "public_holiday", summary: `${rows.length} public holiday(s): ${rows.map((r) => r.holidayDate).join(", ")}` }, tx);
  });
  return { added: rows.length };
}

export async function removeHoliday(userId: string, id: string) {
  await db().transaction(async (tx) => {
    const [row] = await tx.delete(schema.publicHolidays).where(eq(schema.publicHolidays.id, id)).returning();
    if (!row) throw new HrError("Holiday not found");
    await audit({ userId, action: "hr.holidays.remove", entityType: "public_holiday", entityId: id, summary: `${row.holidayDate} ${row.name}` }, tx);
  });
}

/* ───────────────────────────── Leave ───────────────────────────── */

export const LEAVE_REQUEST_SCHEMA = z.object({
  employeeId: z.string().uuid(),
  leaveTypeId: z.string().uuid(),
  startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  halfDay: z.enum(["am", "pm"]).nullish().or(z.literal("").transform(() => null)),
  reason: optText(500),
});

export async function leaveDaysFor(tx: DbOrTx, type: { calendarDays: boolean }, start: string, end: string, halfDay?: string | null) {
  const cal = await workCalendar(tx);
  return countLeaveDays(start, end, { ...cal, calendarDays: type.calendarDays, halfDay: !!halfDay });
}

/** Leave balances for one employee and year. `entitled` is null for types with no fixed entitlement. */
export async function leaveBalances(employeeId: string, year: number, tx: DbOrTx = db()) {
  const [emp] = await tx.select().from(schema.employees).where(eq(schema.employees.id, employeeId)).limit(1);
  if (!emp) throw new HrError("Employee not found");
  const types = await tx.select().from(schema.leaveTypes).where(eq(schema.leaveTypes.isActive, true)).orderBy(asc(schema.leaveTypes.sortOrder), asc(schema.leaveTypes.name));
  const taken = await tx
    .select({ typeId: schema.leaveRequests.leaveTypeId, status: schema.leaveRequests.status, days: sql<string>`SUM(${schema.leaveRequests.days})` })
    .from(schema.leaveRequests)
    .where(and(eq(schema.leaveRequests.employeeId, employeeId), inArray(schema.leaveRequests.status, ["approved", "pending"]), sql`EXTRACT(YEAR FROM ${schema.leaveRequests.startDate}) = ${year}`))
    .groupBy(schema.leaveRequests.leaveTypeId, schema.leaveRequests.status);
  const adj = await tx
    .select({ typeId: schema.leaveAdjustments.leaveTypeId, days: sql<string>`SUM(${schema.leaveAdjustments.days})` })
    .from(schema.leaveAdjustments)
    .where(and(eq(schema.leaveAdjustments.employeeId, employeeId), eq(schema.leaveAdjustments.year, year)))
    .groupBy(schema.leaveAdjustments.leaveTypeId);
  return types
    .filter((t) => !t.gender || !emp.gender || t.gender === emp.gender)
    .map((t) => {
      const entitled = leaveEntitlement({ bands: t.entitlement, prorate: t.prorate, year, hireDate: emp.hireDate, terminationDate: emp.terminationDate });
      const adjustments = Number(adj.find((a) => a.typeId === t.id)?.days ?? 0);
      const approved = Number(taken.find((x) => x.typeId === t.id && x.status === "approved")?.days ?? 0);
      const pending = Number(taken.find((x) => x.typeId === t.id && x.status === "pending")?.days ?? 0);
      const available = entitled === null ? null : entitled + adjustments - approved - pending;
      return { typeId: t.id, code: t.code, name: t.name, paid: t.paid, entitled, adjustments, approved, pending, available };
    });
}

export async function createLeaveRequest(userId: string, raw: unknown, opts: { selfService?: boolean } = {}) {
  const input = LEAVE_REQUEST_SCHEMA.parse(raw);
  if (input.endDate < input.startDate) throw new HrError("The end date is before the start date");
  if (input.halfDay && input.startDate !== input.endDate) throw new HrError("A half day must start and end on the same date");
  if (input.startDate.slice(0, 4) !== input.endDate.slice(0, 4)) throw new HrError("Split leave that crosses into a new year into two requests");
  return db().transaction(async (tx) => {
    const [emp] = await tx.select().from(schema.employees).where(eq(schema.employees.id, input.employeeId)).limit(1);
    if (!emp) throw new HrError("Employee not found");
    if (emp.status !== "active") throw new HrError("Leave can only be recorded for active employees");
    if (input.startDate < emp.hireDate) throw new HrError("Leave cannot start before the hire date");
    const [type] = await tx.select().from(schema.leaveTypes).where(eq(schema.leaveTypes.id, input.leaveTypeId)).limit(1);
    if (!type || !type.isActive) throw new HrError("Leave type not found");
    if (type.gender && emp.gender && type.gender !== emp.gender) throw new HrError(`${type.name} does not apply to this employee`);
    const days = await leaveDaysFor(tx, type, input.startDate, input.endDate, input.halfDay);
    if (!(days > 0)) throw new HrError("Those dates contain no working days (rest days and public holidays are not counted)");
    const overlap = await tx
      .select({ id: schema.leaveRequests.id })
      .from(schema.leaveRequests)
      .where(
        and(
          eq(schema.leaveRequests.employeeId, emp.id),
          inArray(schema.leaveRequests.status, ["pending", "approved"]),
          lte(schema.leaveRequests.startDate, input.endDate),
          gte(schema.leaveRequests.endDate, input.startDate),
        ),
      )
      .limit(1);
    if (overlap.length) throw new HrError("There is already a pending or approved leave request on these dates");
    const year = Number(input.startDate.slice(0, 4));
    const bal = (await leaveBalances(emp.id, year, tx)).find((b) => b.typeId === type.id);
    if (bal && bal.available !== null && days > bal.available) throw new HrError(`Not enough ${type.name.toLowerCase()}: ${bal.available} day(s) available, ${days} requested`);
    const [req] = await tx
      .insert(schema.leaveRequests)
      .values({ employeeId: emp.id, leaveTypeId: type.id, startDate: input.startDate, endDate: input.endDate, halfDay: input.halfDay ?? null, days: String(days), reason: input.reason, createdBy: userId })
      .returning({ id: schema.leaveRequests.id });
    await audit({ userId, action: "hr.leave.request", entityType: "leave_request", entityId: req.id, summary: `${emp.employeeNo} ${type.name} ${input.startDate}–${input.endDate} (${days} day(s))` }, tx);
    if (opts.selfService) {
      await notify(
        { type: "hr.leave_request", title: `Leave request from ${emp.preferredName || emp.fullName}`, body: `${type.name}, ${input.startDate} to ${input.endDate} (${days} day(s))`, entityType: "leave_request", entityId: req.id, permission: "hr.approve" },
        tx,
      );
    }
    return { id: req.id, days };
  });
}

export async function decideLeave(userId: string, id: string, decision: "approved" | "rejected", note?: string | null) {
  return db().transaction(async (tx) => {
    const [req] = await tx.select().from(schema.leaveRequests).where(eq(schema.leaveRequests.id, id)).for("update").limit(1);
    if (!req) throw new HrError("Leave request not found");
    if (req.status !== "pending") throw new HrError(`This request is already ${req.status}`);
    const [emp] = await tx.select({ userId: schema.employees.userId, no: schema.employees.employeeNo }).from(schema.employees).where(eq(schema.employees.id, req.employeeId)).limit(1);
    if (emp?.userId === userId) throw new HrError("You cannot decide your own leave request");
    if (req.createdBy === userId) throw new HrError("You recorded this leave request, so someone else must decide it");
    if (decision === "approved") await assertLeaveMonthOpen(tx, req.employeeId, req.startDate, req.endDate);
    await tx.update(schema.leaveRequests).set({ status: decision, decidedBy: userId, decidedAt: new Date(), decisionNote: note ?? null }).where(eq(schema.leaveRequests.id, id));
    await audit({ userId, action: `hr.leave.${decision === "approved" ? "approve" : "reject"}`, entityType: "leave_request", entityId: id, summary: `${emp?.no} ${req.startDate}–${req.endDate}${note ? `: ${note}` : ""}` }, tx);
  });
}

/** Approving, cancelling or changing unpaid leave must not change a payroll month that is already approved. */
async function assertLeaveMonthOpen(tx: DbOrTx, employeeId: string, start: string, end: string) {
  const months = new Set<string>();
  for (let t = Date.parse(start); t <= Date.parse(end); t += 86_400_000) months.add(new Date(t).toISOString().slice(0, 7));
  for (const ym of months) {
    const [y, m] = ym.split("-").map(Number);
    const [run] = await tx
      .select({ runNo: schema.payrollRuns.runNo, status: schema.payrollRuns.status })
      .from(schema.payrollRuns)
      .innerJoin(schema.payrollItems, eq(schema.payrollItems.runId, schema.payrollRuns.id))
      .where(and(eq(schema.payrollRuns.periodYear, y), eq(schema.payrollRuns.periodMonth, m), ne(schema.payrollRuns.status, "void"), ne(schema.payrollRuns.status, "draft"), eq(schema.payrollItems.employeeId, employeeId)))
      .limit(1);
    if (run) throw new HrError(`Payroll ${run.runNo} for ${ym} is already ${run.status}; void it first or record this leave as an adjustment`);
  }
}

export async function cancelLeave(userId: string, id: string, opts: { ownEmployeeId?: string } = {}) {
  return db().transaction(async (tx) => {
    const [req] = await tx.select().from(schema.leaveRequests).where(eq(schema.leaveRequests.id, id)).for("update").limit(1);
    if (!req) throw new HrError("Leave request not found");
    if (opts.ownEmployeeId && req.employeeId !== opts.ownEmployeeId) throw new HrError("Leave request not found");
    if (!["pending", "approved"].includes(req.status)) throw new HrError(`This request is already ${req.status}`);
    if (opts.ownEmployeeId && req.status === "approved" && req.startDate <= localDate()) throw new HrError("Approved leave that has started can only be cancelled by HR");
    if (req.status === "approved") await assertLeaveMonthOpen(tx, req.employeeId, req.startDate, req.endDate);
    await tx.update(schema.leaveRequests).set({ status: "cancelled", decidedBy: userId, decidedAt: new Date() }).where(eq(schema.leaveRequests.id, id));
    await audit({ userId, action: "hr.leave.cancel", entityType: "leave_request", entityId: id, summary: `${req.startDate}–${req.endDate}` }, tx);
  });
}

export const LEAVE_ADJUSTMENT_SCHEMA = z.object({
  employeeId: z.string().uuid(),
  leaveTypeId: z.string().uuid(),
  year: z.number().int().min(2000).max(2100),
  days: z.number().min(-366).max(366).refine((v) => v !== 0 && Math.round(v * 2) === v * 2, "Use whole or half days"),
  reason: z.string().trim().min(3).max(300),
});

export async function addLeaveAdjustment(userId: string, raw: unknown) {
  const input = LEAVE_ADJUSTMENT_SCHEMA.parse(raw);
  return db().transaction(async (tx) => {
    const [row] = await tx
      .insert(schema.leaveAdjustments)
      .values({ ...input, days: String(input.days), createdBy: userId })
      .returning({ id: schema.leaveAdjustments.id });
    await audit({ userId, action: "hr.leave.adjust", entityType: "employee", entityId: input.employeeId, summary: `${input.days > 0 ? "+" : ""}${input.days} day(s) for ${input.year}: ${input.reason}` }, tx);
    return row;
  });
}

/** Approved unpaid leave days that fall inside a month (counted on working days). */
export async function unpaidLeaveDaysInMonth(tx: DbOrTx, employeeId: string, year: number, month: number) {
  const first = `${year}-${String(month).padStart(2, "0")}-01`;
  const last = new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10);
  const rows = await tx
    .select({ start: schema.leaveRequests.startDate, end: schema.leaveRequests.endDate, halfDay: schema.leaveRequests.halfDay, calendarDays: schema.leaveTypes.calendarDays })
    .from(schema.leaveRequests)
    .innerJoin(schema.leaveTypes, eq(schema.leaveTypes.id, schema.leaveRequests.leaveTypeId))
    .where(
      and(
        eq(schema.leaveRequests.employeeId, employeeId),
        eq(schema.leaveRequests.status, "approved"),
        eq(schema.leaveTypes.paid, false),
        lte(schema.leaveRequests.startDate, last),
        gte(schema.leaveRequests.endDate, first),
      ),
    );
  if (!rows.length) return 0;
  const cal = await workCalendar(tx);
  let days = 0;
  for (const r of rows) {
    const s = r.start > first ? r.start : first;
    const e = r.end < last ? r.end : last;
    days += countLeaveDays(s, e, { ...cal, calendarDays: r.calendarDays, halfDay: !!r.halfDay && r.start === r.end });
  }
  return days;
}

/* ───────────────────────────── Leave types ───────────────────────────── */

export const LEAVE_TYPE_SCHEMA = z.object({
  code: z.string().trim().min(1).max(10).transform((v) => v.toUpperCase()),
  name: z.string().trim().min(2).max(80),
  paid: z.boolean(),
  /** An array, or text such as "0:8, 2:12, 5:16" (completed years : days). */
  entitlement: z
    .preprocess(
      (v) =>
        typeof v === "string"
          ? v
              .split(/[,;\n]/)
              .map((p) => p.trim())
              .filter(Boolean)
              .map((p) => {
                const [y, d] = p.split(":").map((x) => Number(x.trim()));
                return { minYears: y, days: d };
              })
          : v,
      z.array(z.object({ minYears: z.number().min(0).max(60), days: z.number().min(0).max(366) })).nullish(),
    )
    .transform((v) => (v && v.length ? v : null)),
  prorate: z.boolean().default(false),
  calendarDays: z.boolean().default(false),
  carryForwardMax: num0(366),
  gender: z.enum(["female", "male"]).nullish().or(z.literal("").transform(() => null)),
  isActive: z.boolean().default(true),
  sortOrder: num0(1000).pipe(z.number().int()),
  note: optText(300),
});

export async function saveLeaveType(userId: string, id: string | null, raw: unknown) {
  const input = LEAVE_TYPE_SCHEMA.parse(raw);
  const values = { ...input, gender: input.gender ?? null, carryForwardMax: String(input.carryForwardMax) };
  return db().transaction(async (tx) => {
    let rowId = id;
    if (id) {
      const [row] = await tx.update(schema.leaveTypes).set(values).where(eq(schema.leaveTypes.id, id)).returning({ id: schema.leaveTypes.id });
      if (!row) throw new HrError("Leave type not found");
    } else {
      const [row] = await tx.insert(schema.leaveTypes).values(values).returning({ id: schema.leaveTypes.id });
      rowId = row.id;
    }
    await audit({ userId, action: id ? "hr.leave_type.update" : "hr.leave_type.create", entityType: "leave_type", entityId: rowId, summary: `${input.code} ${input.name}`, after: values }, tx);
    return { id: rowId };
  });
}

/** Moves unused balances (up to each type's carry-forward limit) from one year to the next as adjustments. */
export async function carryForwardLeave(userId: string, fromYear: number) {
  return db().transaction(async (tx) => {
    const types = await tx.select().from(schema.leaveTypes).where(and(eq(schema.leaveTypes.isActive, true), sql`${schema.leaveTypes.carryForwardMax} > 0`));
    if (!types.length) throw new HrError("No leave type allows carry-forward. Set a carry-forward limit on the leave type first.");
    const emps = await tx.select({ id: schema.employees.id }).from(schema.employees).where(eq(schema.employees.status, "active"));
    const marker = `Carry forward from ${fromYear}`;
    let created = 0;
    for (const e of emps) {
      const bals = await leaveBalances(e.id, fromYear, tx);
      for (const t of types) {
        const b = bals.find((x) => x.typeId === t.id);
        if (!b || b.available === null || b.available <= 0) continue;
        const [exists] = await tx
          .select({ id: schema.leaveAdjustments.id })
          .from(schema.leaveAdjustments)
          .where(and(eq(schema.leaveAdjustments.employeeId, e.id), eq(schema.leaveAdjustments.leaveTypeId, t.id), eq(schema.leaveAdjustments.year, fromYear + 1), eq(schema.leaveAdjustments.reason, marker)))
          .limit(1);
        if (exists) continue;
        const days = Math.min(b.available, Number(t.carryForwardMax));
        await tx.insert(schema.leaveAdjustments).values({ employeeId: e.id, leaveTypeId: t.id, year: fromYear + 1, days: String(days), reason: marker, createdBy: userId });
        created++;
      }
    }
    await audit({ userId, action: "hr.leave.carry_forward", entityType: "leave_adjustment", summary: `${marker}: ${created} adjustment(s)` }, tx);
    return { created };
  });
}

/* ───────────────────────────── Expense claims ───────────────────────────── */

export const CLAIM_SCHEMA = z.object({
  employeeId: z.string().uuid(),
  expenseDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  categoryId: z.string().uuid(),
  description: z.string().trim().min(3).max(300),
  amount: z.number().positive().max(100_000),
  receiptRef: optText(120),
});

export async function createClaim(userId: string, raw: unknown, opts: { selfService?: boolean; draftId?: string | null } = {}) {
  const input = CLAIM_SCHEMA.parse(raw);
  if (input.expenseDate > localDate()) throw new HrError("The expense date cannot be in the future");
  return db().transaction(async (tx) => {
    // Submitting a saved draft removes it in the same transaction, so it cannot be submitted twice.
    if (opts.draftId) await consumeDraft(tx, { id: userId }, opts.selfService ? "my_claim" : "hr_claim", opts.draftId);
    const [emp] = await tx.select().from(schema.employees).where(eq(schema.employees.id, input.employeeId)).limit(1);
    if (!emp) throw new HrError("Employee not found");
    const [cat] = await tx
      .select({ id: schema.expenseCategories.id, name: schema.expenseCategories.name, code: schema.accounts.code, isActive: schema.expenseCategories.isActive })
      .from(schema.expenseCategories)
      .innerJoin(schema.accounts, eq(schema.accounts.id, schema.expenseCategories.accountId))
      .where(eq(schema.expenseCategories.id, input.categoryId))
      .limit(1);
    if (!cat) throw new HrError("Expense category not found");
    if (!cat.isActive) throw new HrError(`The category ${cat.name} is no longer in use. Choose another category.`);
    if (CONTROL_ACCOUNTS.includes(cat.code)) throw new HrError(`${cat.name} cannot be claimed by staff: it settles supplier stock through Purchasing`);
    if ((await fixedAssetCodes(tx, [cat.code])).length) throw new HrError(`${cat.name} posts to a fixed-asset account; an asset bought by staff is registered under Accounting → Fixed assets`);
    const claimNo = await nextNumber(tx, "CLM");
    const [row] = await tx
      .insert(schema.expenseClaims)
      .values({ ...input, amount: fromSen(toSen(input.amount)), claimNo, createdBy: userId })
      .returning({ id: schema.expenseClaims.id });
    await audit({ userId, action: "hr.claim.create", entityType: "expense_claim", entityId: row.id, summary: `${claimNo} ${emp.employeeNo} RM ${input.amount.toFixed(2)} ${cat.name}` }, tx);
    if (opts.selfService) {
      await notify(
        { type: "hr.claim", title: `Expense claim from ${emp.preferredName || emp.fullName}`, body: `${claimNo}: RM ${input.amount.toFixed(2)} — ${input.description}`, entityType: "expense_claim", entityId: row.id, permission: "hr.approve" },
        tx,
      );
    }
    return { id: row.id, claimNo };
  });
}

export async function decideClaim(userId: string, id: string, decision: "approved" | "rejected", note?: string | null) {
  return db().transaction(async (tx) => {
    const [c] = await tx.select().from(schema.expenseClaims).where(eq(schema.expenseClaims.id, id)).for("update").limit(1);
    if (!c) throw new HrError("Claim not found");
    if (c.status !== "submitted") throw new HrError(`This claim is already ${c.status}`);
    const [emp] = await tx.select({ userId: schema.employees.userId }).from(schema.employees).where(eq(schema.employees.id, c.employeeId)).limit(1);
    if (emp?.userId === userId) throw new HrError("You cannot approve your own claim");
    if (c.createdBy === userId) throw new HrError("You recorded this claim, so someone else must decide it");
    await tx.update(schema.expenseClaims).set({ status: decision, decidedBy: userId, decidedAt: new Date(), decisionNote: note ?? null }).where(eq(schema.expenseClaims.id, id));
    await audit({ userId, action: `hr.claim.${decision === "approved" ? "approve" : "reject"}`, entityType: "expense_claim", entityId: id, summary: `${c.claimNo} RM ${c.amount}${note ? `: ${note}` : ""}` }, tx);
  });
}

/**
 * Cancels a claim that has not been paid. An employee may cancel only their own submitted claim; HR may also cancel
 * an approved one, taking it out of a draft payroll run if it was brought into one. A paid claim is reversed first
 * (reverseClaimPayment with cancel), and a claim in an approved run is corrected in a later run.
 */
export async function cancelClaim(userId: string, id: string, opts: { ownEmployeeId?: string; reason?: string | null } = {}) {
  return db().transaction(async (tx) => {
    const [c] = await tx.select().from(schema.expenseClaims).where(eq(schema.expenseClaims.id, id)).for("update").limit(1);
    if (!c || (opts.ownEmployeeId && c.employeeId !== opts.ownEmployeeId)) throw new HrError("Claim not found");
    if (c.status === "paid") throw new HrError(`${c.claimNo} has been paid: reverse the payment and cancel the claim in one step instead`);
    if (c.status !== "submitted" && !(c.status === "approved" && !opts.ownEmployeeId)) throw new HrError(`A ${c.status} claim cannot be cancelled`);
    let fromRun: string | null = null;
    if (c.payrollRunId) {
      const { removeClaimFromRun } = await import("./payroll/payroll");
      fromRun = await removeClaimFromRun(tx, userId, { id: c.id, claimNo: c.claimNo, payrollRunId: c.payrollRunId });
    }
    await tx.update(schema.expenseClaims).set({ status: "cancelled", payrollRunId: null }).where(eq(schema.expenseClaims.id, id));
    const why = opts.reason?.trim();
    await audit({ userId, action: "hr.claim.cancel", entityType: "expense_claim", entityId: id, summary: `${c.claimNo}${fromRun ? ` (removed from ${fromRun})` : ""}${why ? `: ${why}` : ""}` }, tx);
    return { fromRun };
  });
}

/** Reimburses an approved claim directly from a bank account (outside payroll). */
export async function payClaimDirect(userId: string, id: string, input: { date: string; bankAccountId: string }) {
  return db().transaction(async (tx) => {
    const [c] = await tx
      .select({ claim: schema.expenseClaims, code: schema.accounts.code, emp: schema.employees.employeeNo, empName: schema.employees.fullName })
      .from(schema.expenseClaims)
      .innerJoin(schema.expenseCategories, eq(schema.expenseCategories.id, schema.expenseClaims.categoryId))
      .innerJoin(schema.accounts, eq(schema.accounts.id, schema.expenseCategories.accountId))
      .innerJoin(schema.employees, eq(schema.employees.id, schema.expenseClaims.employeeId))
      .where(eq(schema.expenseClaims.id, id))
      .for("update", { of: schema.expenseClaims })
      .limit(1);
    if (!c) throw new HrError("Claim not found");
    if (c.claim.status !== "approved") throw new HrError("Only approved claims can be paid");
    if (c.claim.payrollRunId) throw new HrError("This claim is included in a payroll run");
    const bank = await bankLedgerCode(tx, input.bankAccountId);
    const amt = toSen(c.claim.amount);
    // Each payment has its own source event, so paying again after a reversed payment posts a new entry.
    const [{ earlier }] = (
      await tx.execute(sql`SELECT COUNT(*)::int AS earlier FROM journal_entries WHERE source_type = 'expense_claim' AND source_id = ${id} AND source_event LIKE 'payment%'`)
    ).rows as { earlier: number }[];
    const je = await postEntry(tx, {
      date: input.date,
      description: `${c.claim.claimNo} reimbursement to ${c.emp}: ${c.claim.description}`,
      sourceType: "expense_claim",
      sourceId: id,
      sourceEvent: earlier ? `payment-${earlier + 1}` : "payment",
      lines: [
        { account: c.code, debit: amt },
        { account: bank, credit: amt },
      ],
      userId,
    });
    if (!je || je.created === false) throw new HrError("The payment could not be posted to the ledger");
    await tx.update(schema.expenseClaims).set({ status: "paid", paidVia: "direct", paidAt: new Date() }).where(eq(schema.expenseClaims.id, id));
    await recordDirectVoucher(tx, {
      kind: "claim",
      payee: `${c.empName} (${c.emp})`,
      description: `${c.claim.claimNo} reimbursement: ${c.claim.description}`,
      amountSen: amt,
      bankAccountId: input.bankAccountId,
      paidDate: input.date,
      journalEntryId: je.id,
      sourceType: "claim_payment",
      sourceId: je.id,
      userId,
      approvedBy: c.claim.decidedBy,
      approvedAt: c.claim.decidedAt,
    });
    await audit({ userId, action: "hr.claim.pay", entityType: "expense_claim", entityId: id, summary: `${c.claim.claimNo} paid RM ${c.claim.amount} (${je?.entryNo ?? "no entry"})` }, tx);
  });
}

/**
 * Undo a direct claim payment: reverses the journal. If the payment did not go through (wrong account, failed
 * transfer) the claim goes back to approved, to be paid again; with `cancel` (the claim was invalid) it is cancelled.
 */
export async function reverseClaimPayment(userId: string, id: string, reason: string, opts: { cancel?: boolean } = {}) {
  return db().transaction(async (tx) => {
    const [c] = await tx.select().from(schema.expenseClaims).where(eq(schema.expenseClaims.id, id)).for("update").limit(1);
    if (!c || c.status !== "paid" || c.paidVia !== "direct") throw new HrError("Only claims paid directly can be reversed here");
    const [je] = await tx
      .select({ id: schema.journalEntries.id })
      .from(schema.journalEntries)
      .where(
        and(
          eq(schema.journalEntries.sourceType, "expense_claim"),
          eq(schema.journalEntries.sourceId, id),
          sql`${schema.journalEntries.sourceEvent} LIKE 'payment%'`,
          sql`NOT EXISTS (SELECT 1 FROM journal_entries r WHERE r.reversal_of_id = ${schema.journalEntries.id})`,
        ),
      )
      .orderBy(desc(schema.journalEntries.createdAt))
      .limit(1);
    if (je) await reverseEntry(tx, je.id, localDate(), userId, reason);
    await tx.update(schema.expenseClaims).set({ status: opts.cancel ? "cancelled" : "approved", paidVia: null, paidAt: null }).where(eq(schema.expenseClaims.id, id));
    await audit({ userId, action: "hr.claim.payment_reverse", entityType: "expense_claim", entityId: id, summary: `${c.claimNo}: ${reason}` }, tx);
    if (opts.cancel) await audit({ userId, action: "hr.claim.cancel", entityType: "expense_claim", entityId: id, summary: `${c.claimNo} (payment reversed): ${reason}` }, tx);
  });
}

export async function bankLedgerCode(tx: DbOrTx, bankAccountId: string) {
  const [bank] = await tx
    .select({ code: schema.accounts.code })
    .from(schema.bankAccounts)
    .innerJoin(schema.accounts, eq(schema.accounts.id, schema.bankAccounts.accountId))
    .where(eq(schema.bankAccounts.id, bankAccountId))
    .limit(1);
  if (!bank) throw new HrError("Bank account not found");
  return bank.code;
}
