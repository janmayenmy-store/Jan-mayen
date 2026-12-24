import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeDb, db, schema } from "@/lib/db";
import { saveSettings } from "@/lib/settings";
import { accountBalances } from "@/lib/services/ledger";
import {
  addHolidays,
  addLeaveAdjustment,
  addRecurringItem,
  cancelClaim,
  createClaim,
  createEmployee,
  createLeaveRequest,
  decideClaim,
  decideLeave,
  payClaimDirect,
  reverseClaimPayment,
  leaveBalances,
  readEmployeePii,
  updateEmployee,
} from "@/lib/services/hr";
import {
  addManualLine,
  approvalBlockers,
  approveRun,
  createRun,
  importContributionTable,
  recalculateRun,
  recordRemittance,
  recordSalaryPayment,
  regenerateRun,
  verifyRuleSet,
  voidRun,
} from "@/lib/services/payroll/payroll";
import { paymentsDue } from "@/lib/services/payments-due";
import { cp8dData, eaStatement, payslipPdf, payslipYearToDate, runSchedule } from "@/lib/services/payroll/documents";
import { listExpenses } from "@/lib/services/accounting-queries";
import { expensesByCategory } from "@/lib/services/analytics/finance";
import { resetDatabase } from "../helpers/db";

const bal = async (code: string) => ((await accountBalances(db(), { to: "2099-12-31", codes: [code] }))[0]?.netSen ?? 0) / 100;

let adminId: string;
let approverId: string;
let staffUserId: string;
let empA: string;
let empB: string;
let bankId: string;
let ruleSetId: string;

const baseEmployee = {
  employmentType: "permanent",
  residency: "citizen",
  paymentMethod: "bank_transfer",
  epfEnabled: true,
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
  tp3Gross: 0,
  tp3Epf: 0,
  tp3Pcb: 0,
  tp3Zakat: 0,
};

beforeAll(async () => {
  await resetDatabase();
  const users = await db()
    .insert(schema.users)
    .values([
      { email: "hr-admin@example.com", name: "HR Admin", role: "super_admin", passwordHash: "x" },
      { email: "director@example.com", name: "Director", role: "director", passwordHash: "x" },
      { email: "staff@example.com", name: "Staff", role: "operations", passwordHash: "x" },
    ])
    .returning();
  [adminId, approverId, staffUserId] = users.map((u) => u.id);
  const [bank] = await db().select().from(schema.bankAccounts).limit(1);
  bankId = bank.id;
  const [rs] = await db().select().from(schema.statutoryRuleSets).limit(1);
  ruleSetId = rs.id;
  await saveSettings("hr", { hrdRegistered: true, hrdRate: 1 }, adminId);
});
afterAll(closeDb);

describe("Employees", () => {
  it("creates employees with encrypted identifiers", async () => {
    const a = await createEmployee(adminId, {
      ...baseEmployee,
      fullName: "Aisyah Rahman",
      hireDate: "2025-01-06",
      dateOfBirth: "1994-02-11",
      gender: "female",
      basicSalary: 5000,
      userId: staffUserId,
      pii: { identityNo: "940211-14-5678", taxNo: "IG12345678090", epfNo: "12345678", bankName: "Maybank", bankAccountNo: "512345678901" },
    });
    empA = a.id;
    expect(a.employeeNo).toBe("EMP-0001");
    const [row] = await db().select().from(schema.employees).where(eq(schema.employees.id, empA));
    expect(row.identityLast4).toBe("5678");
    expect(row.pii).not.toContain("940211");
    const pii = await readEmployeePii(adminId, empA);
    expect(pii.identityNo).toBe("940211-14-5678");
    const [log] = await db().select().from(schema.auditLogs).where(eq(schema.auditLogs.action, "hr.employee.pii_view"));
    expect(log.entityId).toBe(empA);

    const b = await createEmployee(adminId, { ...baseEmployee, fullName: "Daniel Lim", hireDate: "2026-09-16", dateOfBirth: "1999-07-01", gender: "male", basicSalary: 3000 });
    empB = b.id;
  });

  it("keeps sensitive fields when the editor may not change them", async () => {
    await updateEmployee(adminId, empB, { ...baseEmployee, fullName: "Daniel Lim", hireDate: "2026-09-16", dateOfBirth: "1999-07-01", gender: "male", basicSalary: 3000, pii: { identityNo: "SHOULD-NOT-SAVE" } }, { canEditPii: false });
    expect((await readEmployeePii(adminId, empB)).identityNo).toBe("");
  });

  it("refuses to link one login to two employees", async () => {
    await expect(createEmployee(adminId, { ...baseEmployee, fullName: "Someone Else", hireDate: "2026-01-01", basicSalary: 2000, userId: staffUserId })).rejects.toThrow(/already linked/);
  });
});

describe("Leave", () => {
  it("counts working days, enforces balances and separates duties", async () => {
    await addHolidays(adminId, "2026-08-31, Hari Kebangsaan\n2026-09-16, Hari Malaysia");
    const [al] = await db().select().from(schema.leaveTypes).where(eq(schema.leaveTypes.code, "AL"));
    const [ul] = await db().select().from(schema.leaveTypes).where(eq(schema.leaveTypes.code, "UL"));
    // Mon 31 Aug (holiday) – Fri 4 Sep = 4 working days.
    const r = await createLeaveRequest(staffUserId, { employeeId: empA, leaveTypeId: al.id, startDate: "2026-08-31", endDate: "2026-09-04" }, { selfService: true });
    expect(r.days).toBe(4);
    await expect(decideLeave(staffUserId, r.id, "approved")).rejects.toThrow(/own leave/);
    await decideLeave(approverId, r.id, "approved");
    const bals = await leaveBalances(empA, 2026);
    const alBal = bals.find((b) => b.code === "AL")!;
    expect(alBal.entitled).toBe(8);
    expect(alBal.approved).toBe(4);
    expect(alBal.available).toBe(4);
    await expect(createLeaveRequest(adminId, { employeeId: empA, leaveTypeId: al.id, startDate: "2026-10-05", endDate: "2026-10-09" })).rejects.toThrow(/Not enough/);
    await addLeaveAdjustment(adminId, { employeeId: empA, leaveTypeId: al.id, year: 2026, days: 2, reason: "Opening balance brought forward" });
    expect((await leaveBalances(empA, 2026)).find((b) => b.code === "AL")!.available).toBe(6);
    // Two days of unpaid leave in October feed the October payroll.
    const u = await createLeaveRequest(adminId, { employeeId: empA, leaveTypeId: ul.id, startDate: "2026-10-12", endDate: "2026-10-13" });
    await expect(decideLeave(adminId, u.id, "approved")).rejects.toThrow(/You recorded this leave request/);
    await decideLeave(approverId, u.id, "approved");
  });
});

describe("Payroll", () => {
  let septRunId: string;
  let octRunId: string;

  it("generates a September run with pro-rated pay and recurring items", async () => {
    const [allowance] = await db().select().from(schema.payItemTypes).where(eq(schema.payItemTypes.code, "ALLOWANCE"));
    await addRecurringItem(adminId, empA, { itemTypeId: allowance.id, amount: 300, description: "Phone allowance" });
    const run = await createRun(adminId, { year: 2026, month: 9, payDate: "2026-09-28" });
    septRunId = run.id;
    const items = await db().select().from(schema.payrollItems).where(eq(schema.payrollItems.runId, septRunId));
    expect(items).toHaveLength(2);
    const a = items.find((i) => i.employeeId === empA)!;
    const b = items.find((i) => i.employeeId === empB)!;
    expect(Number(a.grossPay)).toBe(5300);
    expect(Number(a.epfEmployee)).toBe(583); // RM5,300 → band 5,300 × 11%
    expect(Number(a.hrdLevy)).toBe(53);
    expect(b.daysPaid).toBe(15);
    expect(Number(b.grossPay)).toBe(1500);
  });

  it("will not approve until the rule set is verified, and again after it changes", async () => {
    const [run] = await db().select().from(schema.payrollRuns).where(eq(schema.payrollRuns.id, septRunId));
    expect((await approvalBlockers(db(), run)).join(" ")).toMatch(/not been verified/);
    await expect(approveRun(approverId, septRunId)).rejects.toThrow(/not been verified/);
    // Importing an official table edits the rule set: it returns to draft and the run must be recalculated.
    const rows = Array.from({ length: 10 }, (_, i) => `${(i + 1) * 600},${((i + 1) * 600 * 0.002).toFixed(2)},${((i + 1) * 600 * 0.002).toFixed(2)}`).join("\n");
    await importContributionTable(adminId, ruleSetId, "eis", `Upper limit,Employer,Employee\n${rows}`);
    const [rs] = await db().select().from(schema.statutoryRuleSets).where(eq(schema.statutoryRuleSets.id, ruleSetId));
    expect(rs.status).toBe("draft");
    // Whoever changed the rule set does not verify it.
    await expect(verifyRuleSet(adminId, ruleSetId, "Checked against test fixtures for the automated suite")).rejects.toThrow(/created or changed this rule set/);
    await verifyRuleSet(approverId, ruleSetId, "Checked against test fixtures for the automated suite");
    await expect(approveRun(approverId, septRunId)).rejects.toThrow(/recalculate/i);
    await recalculateRun(adminId, septRunId);
    const [after] = await db().select().from(schema.payrollRuns).where(eq(schema.payrollRuns.id, septRunId));
    expect(await approvalBlockers(db(), after)).toEqual([]);
  });

  it("approves, posts a balanced accrual and freezes the run", async () => {
    await expect(approveRun(adminId, septRunId)).rejects.toThrow(/You prepared this payroll run/);
    const res = await approveRun(approverId, septRunId);
    expect(res.entryNo).toBeTruthy();
    const [run] = await db().select().from(schema.payrollRuns).where(eq(schema.payrollRuns.id, septRunId));
    expect(run.status).toBe("approved");
    const items = await db().select().from(schema.payrollItems).where(eq(schema.payrollItems.runId, septRunId));
    const sum = (k: keyof (typeof items)[number]) => items.reduce((a, i) => a + Number(i[k]), 0);
    expect(await bal("2310")).toBeCloseTo(-sum("netPay"), 2);
    expect(await bal("2320")).toBeCloseTo(-(sum("epfEmployee") + sum("epfEmployer")), 2);
    expect((await bal("6010")) + (await bal("6020")) + (await bal("6030"))).toBeCloseTo(sum("grossPay"), 2);
    expect(await bal("6040")).toBeCloseTo(sum("epfEmployer"), 2);
    expect(await bal("6050")).toBeCloseTo(sum("socsoEmployer") + sum("eisEmployer"), 2);
    expect(await bal("6060")).toBeCloseTo(sum("hrdLevy"), 2);
    const [{ dr, cr }] = (
      await db().execute<{ dr: string; cr: string }>(sql`SELECT SUM(debit) dr, SUM(credit) cr FROM journal_lines jl JOIN journal_entries je ON je.id = jl.journal_entry_id WHERE je.source_type = 'payroll_run'`)
    ).rows;
    expect(Number(dr)).toBeCloseTo(Number(cr), 2);
    await expect(db().update(schema.payrollItems).set({ netPay: "1.00" }).where(eq(schema.payrollItems.runId, septRunId))).rejects.toThrow();

    // Payments due: the approved run's net salaries and each agency's contributions, agreeing with the payables.
    const due = await paymentsDue({ today: "2026-10-01", paidFrom: "2026-09-01", paidTo: "2026-10-31", payroll: true });
    const sal = due.rows.find((r) => r.key === `sal:${septRunId}`)!;
    expect(sal).toMatchObject({ status: "unpaid", type: "salaries", dueDate: run.payDate });
    expect(sal.amount).toBeCloseTo(sum("netPay"), 2);
    const epf = due.rows.find((r) => r.key === `remit:${septRunId}:epf`)!;
    expect(epf).toMatchObject({ status: "unpaid", dueDate: "2026-10-15", timing: "later" });
    expect(epf.amount).toBeCloseTo(sum("epfEmployee") + sum("epfEmployer"), 2);
    for (const c of due.checks) expect(c.difference, c.account).toBe(0);
  });

  it("brings approved claims and unpaid leave into October", async () => {
    const [cat] = await db().select().from(schema.expenseCategories).where(eq(schema.expenseCategories.name, "Postage and courier"));
    const c = await createClaim(staffUserId, { employeeId: empA, expenseDate: "2026-10-02", categoryId: cat.id, description: "Courier for samples", amount: 45.5 }, { selfService: true });
    await decideClaim(approverId, c.id, "approved");
    const run = await createRun(adminId, { year: 2026, month: 10, payDate: "2026-10-28" });
    octRunId = run.id;
    const [a] = await db().select().from(schema.payrollItems).where(and(eq(schema.payrollItems.runId, octRunId), eq(schema.payrollItems.employeeId, empA)));
    expect(Number(a.unpaidLeaveDays)).toBe(2);
    expect(Number(a.reimbursements)).toBe(45.5);
    // 5,000 basic − 2 × (5,000 ÷ 26) + 300 allowance
    expect(Number(a.grossPay)).toBeCloseTo(5000 - Math.round((5000 / 26) * 2 * 100) / 100 + 300, 2);
    // Year-to-date from September feeds MTD.
    expect(JSON.stringify(a.trace)).toContain("ΣY");
    const [bonus] = await db().select().from(schema.payItemTypes).where(eq(schema.payItemTypes.code, "BONUS"));
    await addManualLine(adminId, octRunId, a.id, { itemTypeId: bonus.id, amount: 2000, description: "Festive bonus" });
    await regenerateRun(adminId, octRunId); // keeps the manual line
    const lines = await db().select().from(schema.payrollItemLines).innerJoin(schema.payrollItems, eq(schema.payrollItems.id, schema.payrollItemLines.itemId)).where(eq(schema.payrollItems.runId, octRunId));
    expect(lines.some((l) => l.payroll_item_lines.code === "BONUS")).toBe(true);
    expect(lines.some((l) => l.payroll_item_lines.source === "claim")).toBe(true);

    // The payslip's year to date: September (approved) plus this October run, employee and employer.
    const [sept] = await db().select().from(schema.payrollItems).where(and(eq(schema.payrollItems.runId, septRunId), eq(schema.payrollItems.employeeId, empA)));
    const [oct] = await db().select().from(schema.payrollItems).where(and(eq(schema.payrollItems.runId, octRunId), eq(schema.payrollItems.employeeId, empA)));
    const [octRun] = await db().select().from(schema.payrollRuns).where(eq(schema.payrollRuns.id, octRunId));
    const ytd = await payslipYearToDate(empA, octRun);
    const both = (k: "grossPay" | "epfEmployee" | "socsoEmployee" | "eisEmployee" | "pcb" | "netPay" | "epfEmployer" | "socsoEmployer" | "eisEmployer" | "hrdLevy") => Number(sept[k]) + Number(oct[k]);
    for (const k of ["grossPay", "epfEmployee", "socsoEmployee", "eisEmployee", "pcb", "netPay", "epfEmployer", "socsoEmployer", "eisEmployer", "hrdLevy"] as const) expect(ytd[k], k).toBeCloseTo(both(k), 2);
    // September's own payslip counts September only.
    const [septRun] = await db().select().from(schema.payrollRuns).where(eq(schema.payrollRuns.id, septRunId));
    expect((await payslipYearToDate(empA, septRun)).grossPay).toBeCloseTo(Number(sept.grossPay), 2);
  });

  it("documents: payslip, schedules and year-end data", async () => {
    const [a] = await db().select().from(schema.payrollItems).where(and(eq(schema.payrollItems.runId, septRunId), eq(schema.payrollItems.employeeId, empA)));
    const slip = await payslipPdf(a.id, { revealIds: false });
    expect(slip.pdf.subarray(0, 4).toString()).toBe("%PDF");
    const epf = await runSchedule(septRunId, "epf", false, "xlsx");
    expect(epf.sheets[0].rows[0].ic).not.toContain("940211");
    const epfFull = await runSchedule(septRunId, "epf", true, "xlsx");
    expect(epfFull.sheets[0].rows[0].ic).toBe("940211-14-5678");
    const ea = await eaStatement(2026, empA, false);
    expect(ea.kpis[0].value).toBe(5300);
    const cp8d = await cp8dData(2026, false);
    expect(cp8d.sheets[0].rows).toHaveLength(2);
  });

  it("records salary payment and remittances, then blocks void", async () => {
    await recordSalaryPayment(approverId, septRunId, { date: "2026-09-28", bankAccountId: bankId });
    expect(await bal("2310")).toBeCloseTo(0, 2);
    await recordRemittance(approverId, septRunId, { agency: "epf", date: "2026-10-10", bankAccountId: bankId, reference: "EPF-SEP" });
    expect(await bal("2320")).toBeCloseTo(0, 2);
    await expect(recordRemittance(approverId, septRunId, { agency: "epf", date: "2026-10-10", bankAccountId: bankId })).rejects.toThrow(/already/);
    await expect(voidRun(approverId, septRunId, "test")).rejects.toThrow(/paid/);

    // Paid items move to the paid list with their dates and references; the rest are overdue after the 15th.
    const due = await paymentsDue({ today: "2026-10-20", paidFrom: "2026-09-01", paidTo: "2026-10-31", payroll: true });
    expect(due.rows.find((r) => r.key === `sal:${septRunId}`)).toMatchObject({ status: "paid", paidOn: "2026-09-28" });
    expect(due.rows.find((r) => r.key === `remit:${septRunId}:epf`)).toMatchObject({ status: "paid", paidOn: "2026-10-10", paidReference: "EPF-SEP" });
    expect(due.rows.find((r) => r.key === `remit:${septRunId}:socso`)).toMatchObject({ status: "unpaid", timing: "overdue", dueDate: "2026-10-15" });
    for (const c of due.checks) expect(c.difference, c.account).toBe(0);
    const outside = await paymentsDue({ today: "2026-10-20", paidFrom: "2026-11-01", paidTo: "2026-11-30", payroll: true });
    expect(outside.rows.some((r) => r.key === `sal:${septRunId}`)).toBe(false);
    const noPayroll = await paymentsDue({ today: "2026-10-20", paidFrom: "2026-09-01", paidTo: "2026-10-31", payroll: false });
    expect(noPayroll.rows.some((r) => r.type === "salaries" || r.type === "statutory" || r.type === "claim")).toBe(false);
  });

  it("voids an approved October run and reverses its journal", async () => {
    await recalculateRun(adminId, octRunId);
    await approveRun(approverId, octRunId);
    // The approved run posts the claim, so Accounting → Expenses lists it, dated the last day of the run's month.
    const listed = (await listExpenses({ from: "2026-10-01", to: "2026-10-31" })).rows.filter((r) => r.kind === "claim");
    expect(listed).toMatchObject([{ date: "2026-10-31", accountCode: "6240", total: 45.5, paymentMethod: "claim_payroll", paidBy: "Staff claim, through payroll" }]);
    expect(listed[0].journalId).toBeTruthy();
    const byCat = await expensesByCategory({ start: "2026-10-01", end: "2026-10-31" });
    expect(byCat.find((c) => c.account === "6240")).toMatchObject({ count: 1, amount: 45.5 });
    const before = await bal("6010");
    await voidRun(approverId, octRunId, "Wrong bonus amount");
    expect((await listExpenses({ from: "2026-10-01", to: "2026-10-31" })).rows.filter((r) => r.kind === "claim")).toEqual([]);
    const after = await bal("6010");
    expect(after).toBeLessThan(before);
    const [claim] = await db().select().from(schema.expenseClaims);
    expect(claim.payrollRunId).toBeNull();
    // A new October run can be prepared after the void.
    const again = await createRun(adminId, { year: 2026, month: 10, payDate: "2026-10-28" });
    expect(again.id).not.toBe(octRunId);
  });

  it("lists a claim paid directly on Accounting → Expenses, dated as paid, until the payment is reversed", async () => {
    const [cat] = await db().select().from(schema.expenseCategories).where(eq(schema.expenseCategories.name, "Stationery and printing"));
    const c = await createClaim(staffUserId, { employeeId: empA, expenseDate: "2026-11-03", categoryId: cat.id, description: "Printer paper", amount: 15, receiptRef: "R-77" }, { selfService: true });
    await decideClaim(approverId, c.id, "approved");
    expect((await listExpenses({ q: c.claimNo })).rows).toEqual([]); // approved but not yet in the ledger
    await payClaimDirect(approverId, c.id, { date: "2026-11-05", bankAccountId: bankId });
    const [row] = (await listExpenses({ q: c.claimNo })).rows;
    expect(row).toMatchObject({ kind: "claim", expenseNo: c.claimNo, date: "2026-11-05", accountCode: "6210", total: 15, paidBy: "Staff claim, paid directly", reference: "R-77", status: "posted" });
    expect(row.bank).toBeTruthy();
    expect((await listExpenses({ category: cat.id, from: "2026-11-01", to: "2026-11-30" })).sumTotal).toBe(15);
    await reverseClaimPayment(approverId, c.id, "Paid to the wrong account");
    expect((await listExpenses({ q: c.claimNo })).rows).toEqual([]);
    await payClaimDirect(approverId, c.id, { date: "2026-11-06", bankAccountId: bankId });
    expect((await listExpenses({ q: c.claimNo })).rows.map((r) => r.date)).toEqual(["2026-11-06"]);
    // Paid, reversed and paid again: the expense is in the ledger once.
    expect(await bal("6210")).toBeCloseTo(15, 2);
    await reverseClaimPayment(approverId, c.id, "Second test reversal");
    expect(await bal("6210")).toBeCloseTo(0, 2);
  });

  it("cancels an invalid claim: reversing its payment in the same step, or taking it out of a draft run", async () => {
    const [cat] = await db().select().from(schema.expenseCategories).where(eq(schema.expenseCategories.name, "Stationery and printing"));
    const today = "2026-11-10";
    const claimRow = async (id: string) => (await db().select().from(schema.expenseClaims).where(eq(schema.expenseClaims.id, id)))[0];

    // Paid directly, then found invalid: reverse and cancel in one step. It is no longer owed and the ledger nets to nil.
    const x = await createClaim(staffUserId, { employeeId: empA, expenseDate: "2026-11-04", categoryId: cat.id, description: "Invalid receipt", amount: 22 }, { selfService: true });
    await decideClaim(approverId, x.id, "approved");
    await payClaimDirect(approverId, x.id, { date: "2026-11-07", bankAccountId: bankId });
    await expect(cancelClaim(approverId, x.id)).rejects.toThrow(/reverse the payment/);
    await reverseClaimPayment(approverId, x.id, "Invalid", { cancel: true });
    expect(await claimRow(x.id)).toMatchObject({ status: "cancelled", paidVia: null });
    expect(await bal("6210")).toBeCloseTo(0, 2);
    const due = await paymentsDue({ today, paidFrom: "2026-11-01", paidTo: "2026-11-30", payroll: true });
    expect(due.rows.some((r) => r.reference === x.claimNo)).toBe(false);

    // Approved and brought into a draft payroll run: cancelling takes it out of the run and recalculates the employee.
    const y = await createClaim(staffUserId, { employeeId: empA, expenseDate: "2026-10-05", categoryId: cat.id, description: "Duplicate claim", amount: 30 }, { selfService: true });
    await decideClaim(approverId, y.id, "approved");
    const [draftRun] = await db().select().from(schema.payrollRuns).where(and(eq(schema.payrollRuns.periodMonth, 10), eq(schema.payrollRuns.status, "draft")));
    await regenerateRun(adminId, draftRun.id);
    expect((await claimRow(y.id)).payrollRunId).toBe(draftRun.id);
    const item = async () => (await db().select().from(schema.payrollItems).where(and(eq(schema.payrollItems.runId, draftRun.id), eq(schema.payrollItems.employeeId, empA))))[0];
    const before = await item();
    const res = await cancelClaim(approverId, y.id, { reason: "Duplicate" });
    expect(res.fromRun).toBe(draftRun.runNo);
    expect(await claimRow(y.id)).toMatchObject({ status: "cancelled", payrollRunId: null });
    const after = await item();
    expect(Number(after.reimbursements)).toBeCloseTo(Number(before.reimbursements) - 30, 2);
    expect(Number(after.netPay)).toBeCloseTo(Number(before.netPay) - 30, 2);
    const lines = await db().select().from(schema.payrollItemLines).where(eq(schema.payrollItemLines.itemId, after.id));
    expect(lines.some((l) => l.sourceId === y.id)).toBe(false);
    const [runAfter] = await db().select().from(schema.payrollRuns).where(eq(schema.payrollRuns.id, draftRun.id));
    const items = await db().select().from(schema.payrollItems).where(eq(schema.payrollItems.runId, draftRun.id));
    expect(Number(runAfter.totalNet)).toBeCloseTo(items.reduce((a, i) => a + Number(i.netPay), 0), 2);
    // Taking a claim out changes the run, so whoever did it cannot also approve the run.
    await expect(approveRun(approverId, draftRun.id)).rejects.toThrow(/You prepared this payroll run/);
    expect((await paymentsDue({ today, paidFrom: "2026-11-01", paidTo: "2026-11-30", payroll: true })).rows.some((r) => r.reference === y.claimNo)).toBe(false);

    // A claim in an approved or paid run is paid with that run: it cannot be cancelled, only corrected later.
    const z = await createClaim(staffUserId, { employeeId: empA, expenseDate: "2026-09-05", categoryId: cat.id, description: "Already in September", amount: 10 }, { selfService: true });
    await decideClaim(approverId, z.id, "approved");
    await db().update(schema.expenseClaims).set({ payrollRunId: septRunId }).where(eq(schema.expenseClaims.id, z.id));
    await expect(cancelClaim(approverId, z.id)).rejects.toThrow(/which is paid.*deduction in a later run/);
    expect((await claimRow(z.id)).status).toBe("approved");
    // An employee may still cancel only their own submitted claim.
    const [me] = await db().select().from(schema.employees).where(eq(schema.employees.id, empA));
    await expect(cancelClaim(staffUserId, z.id, { ownEmployeeId: me.id })).rejects.toThrow(/cannot be cancelled/);
  });
});
