/**
 * Payroll documents: payslips (PDF), statutory schedules per run, bank payment file, and year-end
 * EA / CP8D data. Schedules are working papers for entering figures into KWSP i-Akaun, PERKESO ASSIST,
 * LHDN e-PCB Plus / e-Data Praisi and HRD Corp — they are NOT the portals' upload formats, which change
 * and must be generated with the agencies' own tools or verified templates.
 */
import PDFDocument from "pdfkit";
import { and, asc, eq, inArray, lt, or, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { ReportDoc, Sheet } from "@/lib/export";
import { formatDate } from "@/lib/dates";
import { getSettings } from "@/lib/settings";
import { toSen, fromSen } from "@/lib/money";
import { decryptPii, type EmployeePii } from "../hr";
import { AGENCIES, PayrollError, agencyTotals, periodLabel } from "./payroll";

const n = (v: string | number | null | undefined) => Number(v ?? 0);
const mask = (v: string, keep = 4) => (!v ? "" : v.length <= keep ? "•".repeat(v.length) : `${"•".repeat(Math.max(0, v.length - keep))}${v.slice(-keep)}`);

type Profile = { employeeNo: string; fullName: string; department?: string | null; position?: string | null; identityLast4?: string | null; pcbCategory: number; childReliefUnits: number; residency: string; paymentMethod: string; taxResident: boolean };

async function runWithItems(runId: string) {
  const [run] = await db().select().from(schema.payrollRuns).where(eq(schema.payrollRuns.id, runId)).limit(1);
  if (!run) throw new PayrollError("Payroll run not found");
  const items = await db()
    .select({ item: schema.payrollItems, pii: schema.employees.pii })
    .from(schema.payrollItems)
    .innerJoin(schema.employees, eq(schema.employees.id, schema.payrollItems.employeeId))
    .where(eq(schema.payrollItems.runId, runId))
    .orderBy(asc(schema.employees.employeeNo));
  return { run, items: items.map((r) => ({ ...r.item, profile: r.item.profile as Profile, pii: decryptPii(r.pii) })) };
}

const ids = (pii: EmployeePii, reveal: boolean) => ({
  identityNo: reveal ? pii.identityNo : mask(pii.identityNo),
  taxNo: reveal ? pii.taxNo : mask(pii.taxNo),
  epfNo: reveal ? pii.epfNo : mask(pii.epfNo),
  socsoNo: reveal ? pii.socsoNo : mask(pii.socsoNo),
  bankAccountNo: reveal ? pii.bankAccountNo : mask(pii.bankAccountNo),
});

const PORTAL_NOTE = "Working paper prepared from ERP payroll data for checking and entering figures in the agency's portal. It is not the portal's upload file format.";

export type ScheduleType = "summary" | "epf" | "socso" | "eis" | "pcb" | "hrd" | "bank";

export const SCHEDULES: Record<ScheduleType, { label: string; needsIds: boolean }> = {
  summary: { label: "Payroll summary", needsIds: false },
  epf: { label: "EPF contribution schedule", needsIds: true },
  socso: { label: "SOCSO & LINDUNG schedule", needsIds: true },
  eis: { label: "EIS schedule", needsIds: true },
  pcb: { label: "PCB / MTD schedule (CP39 data)", needsIds: true },
  hrd: { label: "HRD Corp levy schedule", needsIds: false },
  bank: { label: "Bank payment list", needsIds: true },
};

/** Builds one schedule for a run. `revealIds` shows full IC, tax, EPF, SOCSO and bank numbers. */
export async function runSchedule(runId: string, type: ScheduleType, revealIds: boolean, format: "csv" | "xlsx" | "pdf"): Promise<ReportDoc> {
  const { run, items } = await runWithItems(runId);
  const hr = await getSettings("hr");
  const company = await getSettings("company");
  const period = periodLabel(run.periodYear, run.periodMonth);
  const totals = await agencyTotals(db(), runId);
  const meta = [
    { label: "Employer", value: company.legalName },
    { label: "Payroll", value: `${run.runNo} — ${period} (${run.status})` },
    { label: "Pay date", value: formatDate(run.payDate) },
  ];
  const notes: string[] = [];
  if (!run.ruleSetVerified) notes.push("The statutory rule set used for this run had not been verified when it was calculated.");
  if (run.status === "draft") notes.push("DRAFT — figures may still change.");
  if (SCHEDULES[type].needsIds && !revealIds) notes.push("Identification and account numbers are masked: you do not have permission to view them.");

  let sheet: Sheet;
  const rows = items;
  switch (type) {
    case "summary": {
      const full = format !== "pdf";
      sheet = {
        name: "Payroll summary",
        columns: full
          ? [
              { key: "no", label: "Employee no" },
              { key: "name", label: "Name" },
              { key: "gross", label: "Gross pay", format: "money" },
              { key: "epfEe", label: "EPF (employee)", format: "money" },
              { key: "socsoEe", label: "SOCSO (employee)", format: "money" },
              { key: "eisEe", label: "EIS (employee)", format: "money" },
              { key: "lindung", label: "LINDUNG", format: "money" },
              { key: "pcb", label: "PCB / MTD", format: "money" },
              { key: "zakat", label: "Zakat", format: "money" },
              { key: "other", label: "Other deductions", format: "money" },
              { key: "reimb", label: "Reimbursements", format: "money" },
              { key: "net", label: "Net pay", format: "money" },
              { key: "epfEr", label: "EPF (employer)", format: "money" },
              { key: "socsoEr", label: "SOCSO (employer)", format: "money" },
              { key: "eisEr", label: "EIS (employer)", format: "money" },
              { key: "hrd", label: "HRD levy", format: "money" },
              { key: "cost", label: "Employer cost", format: "money" },
            ]
          : [
              { key: "name", label: "Employee" },
              { key: "gross", label: "Gross pay", format: "money" },
              { key: "statutory", label: "Employee statutory", format: "money" },
              { key: "pcb", label: "PCB / MTD", format: "money" },
              { key: "otherAll", label: "Zakat & other", format: "money" },
              { key: "net", label: "Net pay", format: "money" },
              { key: "cost", label: "Employer cost", format: "money" },
            ],
        rows: rows.map((i) => ({
          no: i.profile.employeeNo,
          name: format === "pdf" ? `${i.profile.fullName} (${i.profile.employeeNo})` : i.profile.fullName,
          gross: n(i.grossPay),
          epfEe: n(i.epfEmployee),
          socsoEe: n(i.socsoEmployee),
          eisEe: n(i.eisEmployee),
          lindung: n(i.lindungEmployee),
          statutory: n(i.epfEmployee) + n(i.socsoEmployee) + n(i.eisEmployee) + n(i.lindungEmployee),
          pcb: n(i.pcb),
          zakat: n(i.zakat),
          other: n(i.otherDeductions),
          otherAll: n(i.zakat) + n(i.otherDeductions),
          reimb: n(i.reimbursements),
          net: n(i.netPay),
          epfEr: n(i.epfEmployer),
          socsoEr: n(i.socsoEmployer),
          eisEr: n(i.eisEmployer),
          hrd: n(i.hrdLevy),
          cost: n(i.employerCost),
        })),
      };
      break;
    }
    case "epf":
      meta.push({ label: "EPF employer no.", value: hr.epfEmployerNo || "not set" });
      sheet = {
        name: "EPF",
        note: PORTAL_NOTE,
        columns: [
          { key: "member", label: "EPF member no." },
          { key: "ic", label: "IC / passport no." },
          { key: "name", label: "Name" },
          { key: "wage", label: "Wages", format: "money" },
          { key: "er", label: "Employer", format: "money" },
          { key: "ee", label: "Employee", format: "money" },
          { key: "total", label: "Total", format: "money" },
        ],
        rows: rows
          .filter((i) => n(i.epfEmployee) + n(i.epfEmployer) > 0)
          .map((i) => {
            const id = ids(i.pii, revealIds);
            return { member: id.epfNo, ic: id.identityNo, name: i.profile.fullName, wage: n(i.epfWage), er: n(i.epfEmployer), ee: n(i.epfEmployee), total: n(i.epfEmployer) + n(i.epfEmployee) };
          }),
      };
      notes.push(`Total payable to KWSP: RM ${fromSen(totals.epf)}.`);
      break;
    case "socso":
      meta.push({ label: "SOCSO employer code", value: hr.socsoEmployerNo || "not set" });
      sheet = {
        name: "SOCSO & LINDUNG",
        note: PORTAL_NOTE,
        columns: [
          { key: "ic", label: "IC / passport no." },
          { key: "name", label: "Name" },
          { key: "wage", label: "Wages", format: "money" },
          { key: "er", label: "SOCSO employer", format: "money" },
          { key: "ee", label: "SOCSO employee", format: "money" },
          { key: "lindung", label: "LINDUNG employee", format: "money" },
          { key: "total", label: "Total", format: "money" },
        ],
        rows: rows
          .filter((i) => n(i.socsoEmployer) + n(i.socsoEmployee) + n(i.lindungEmployee) > 0)
          .map((i) => ({
            ic: ids(i.pii, revealIds).identityNo,
            name: i.profile.fullName,
            wage: n(i.socsoWage),
            er: n(i.socsoEmployer),
            ee: n(i.socsoEmployee),
            lindung: n(i.lindungEmployee),
            total: n(i.socsoEmployer) + n(i.socsoEmployee) + n(i.lindungEmployee),
          })),
      };
      notes.push(`Total payable to PERKESO for SOCSO and LINDUNG: RM ${fromSen(totals.socso)}.`);
      break;
    case "eis":
      meta.push({ label: "SOCSO employer code", value: hr.socsoEmployerNo || "not set" });
      sheet = {
        name: "EIS",
        note: PORTAL_NOTE,
        columns: [
          { key: "ic", label: "IC / passport no." },
          { key: "name", label: "Name" },
          { key: "wage", label: "Wages", format: "money" },
          { key: "er", label: "Employer", format: "money" },
          { key: "ee", label: "Employee", format: "money" },
          { key: "total", label: "Total", format: "money" },
        ],
        rows: rows
          .filter((i) => n(i.eisEmployer) + n(i.eisEmployee) > 0)
          .map((i) => ({ ic: ids(i.pii, revealIds).identityNo, name: i.profile.fullName, wage: n(i.eisWage), er: n(i.eisEmployer), ee: n(i.eisEmployee), total: n(i.eisEmployer) + n(i.eisEmployee) })),
      };
      notes.push(`Total payable to PERKESO for EIS: RM ${fromSen(totals.eis)}.`);
      break;
    case "pcb": {
      meta.push({ label: "Employer E no.", value: hr.lhdnEmployerNo || "not set" });
      const cp38 = await db()
        .select({ itemId: schema.payrollItemLines.itemId, amount: schema.payrollItemLines.amount })
        .from(schema.payrollItemLines)
        .where(and(inArray(schema.payrollItemLines.itemId, rows.length ? rows.map((r) => r.id) : ["00000000-0000-0000-0000-000000000000"]), eq(schema.payrollItemLines.code, "CP38")));
      const cp38By = new Map<string, number>();
      for (const c of cp38) cp38By.set(c.itemId, (cp38By.get(c.itemId) ?? 0) + n(c.amount));
      sheet = {
        name: "PCB",
        note: PORTAL_NOTE,
        columns: [
          { key: "tax", label: "Income tax no." },
          { key: "ic", label: "IC / passport no." },
          { key: "name", label: "Name" },
          { key: "cat", label: "Category" },
          { key: "pcb", label: "MTD", format: "money" },
          { key: "cp38", label: "CP38", format: "money" },
          { key: "zakat", label: "Zakat", format: "money" },
        ],
        rows: rows
          .filter((i) => n(i.pcb) > 0 || (cp38By.get(i.id) ?? 0) > 0 || n(i.zakat) > 0)
          .map((i) => {
            const id = ids(i.pii, revealIds);
            return { tax: id.taxNo, ic: id.identityNo, name: i.profile.fullName, cat: i.profile.taxResident ? `KA${i.profile.pcbCategory}${i.profile.pcbCategory > 1 && i.profile.childReliefUnits ? ` (${i.profile.childReliefUnits})` : ""}` : "Non-resident", pcb: n(i.pcb), cp38: cp38By.get(i.id) ?? 0, zakat: n(i.zakat) };
          }),
      };
      notes.push(`Total payable to LHDN (MTD + CP38): RM ${fromSen(totals.pcb)}. Zakat is paid to the state zakat authority, not LHDN.`);
      break;
    }
    case "hrd":
      meta.push({ label: "HRD Corp MyCoID", value: hr.hrdCorpNo || "not set" });
      sheet = {
        name: "HRD levy",
        columns: [
          { key: "no", label: "Employee no" },
          { key: "name", label: "Name" },
          { key: "wage", label: "Levy wages", format: "money" },
          { key: "levy", label: "Levy", format: "money" },
        ],
        rows: rows.filter((i) => n(i.hrdLevy) > 0).map((i) => ({ no: i.profile.employeeNo, name: i.profile.fullName, wage: n(i.hrdWage), levy: n(i.hrdLevy) })),
      };
      notes.push(`Total HRD Corp levy: RM ${fromSen(totals.hrd)}.`);
      break;
    case "bank":
      sheet = {
        name: "Bank payments",
        note: "Generic list for keying or adapting to your bank's bulk-payment template. Check account details before paying.",
        columns: [
          { key: "name", label: "Beneficiary" },
          { key: "bank", label: "Bank" },
          { key: "account", label: "Account no." },
          { key: "amount", label: "Amount", format: "money" },
          { key: "reference", label: "Reference" },
          { key: "method", label: "Method" },
        ],
        rows: rows
          .filter((i) => n(i.netPay) > 0)
          .map((i) => ({
            name: i.pii.bankAccountName || i.profile.fullName,
            bank: i.pii.bankName,
            account: ids(i.pii, revealIds).bankAccountNo,
            amount: n(i.netPay),
            reference: `Salary ${period}`.slice(0, 20),
            method: i.profile.paymentMethod.replace("_", " "),
          })),
      };
      break;
  }
  return { title: `${SCHEDULES[type].label} — ${period}`, meta, kpis: [], sheets: [sheet], notes };
}

/* ───────────── Payslip ───────────── */

/**
 * Year-to-date totals for one employee with this employer: the approved and paid runs of the year before this one,
 * plus this payslip's own run (a draft run's payslip says DRAFT). A previous employer's pay (TP3) is not included.
 */
export async function payslipYearToDate(employeeId: string, run: { id: string; periodYear: number; periodMonth: number }) {
  const t = schema.payrollItems;
  const total = (c: typeof t.grossPay) => sql<string>`COALESCE(SUM(${c}), 0)`;
  const [r] = await db()
    .select({
      grossPay: total(t.grossPay),
      taxablePay: sql<string>`COALESCE(SUM(${t.grossNormal} + ${t.grossAdditional}), 0)`,
      epfEmployee: total(t.epfEmployee),
      socsoEmployee: total(t.socsoEmployee),
      eisEmployee: total(t.eisEmployee),
      lindungEmployee: total(t.lindungEmployee),
      pcb: total(t.pcb),
      zakat: total(t.zakat),
      totalDeductions: total(t.totalDeductions),
      netPay: total(t.netPay),
      epfEmployer: total(t.epfEmployer),
      socsoEmployer: total(t.socsoEmployer),
      eisEmployer: total(t.eisEmployer),
      hrdLevy: total(t.hrdLevy),
    })
    .from(t)
    .innerJoin(schema.payrollRuns, eq(schema.payrollRuns.id, t.runId))
    .where(
      and(
        eq(t.employeeId, employeeId),
        eq(schema.payrollRuns.periodYear, run.periodYear),
        or(
          eq(schema.payrollRuns.id, run.id),
          and(lt(schema.payrollRuns.periodMonth, run.periodMonth), inArray(schema.payrollRuns.status, ["approved", "paid"])),
        ),
      ),
    );
  return Object.fromEntries(Object.entries(r).map(([k, v]) => [k, Number(v)])) as { [K in keyof typeof r]: number };
}

export async function payslipPdf(itemId: string, opts: { revealIds: boolean }): Promise<{ pdf: Buffer; filename: string }> {
  const [row] = await db()
    .select({ item: schema.payrollItems, run: schema.payrollRuns, emp: schema.employees })
    .from(schema.payrollItems)
    .innerJoin(schema.payrollRuns, eq(schema.payrollRuns.id, schema.payrollItems.runId))
    .innerJoin(schema.employees, eq(schema.employees.id, schema.payrollItems.employeeId))
    .where(eq(schema.payrollItems.id, itemId))
    .limit(1);
  if (!row) throw new PayrollError("Payslip not found");
  const { item, run, emp } = row;
  const p = item.profile as Profile;
  const lines = await db().select().from(schema.payrollItemLines).where(eq(schema.payrollItemLines.itemId, itemId)).orderBy(asc(schema.payrollItemLines.sortOrder));
  const company = await getSettings("company");
  const hr = await getSettings("hr");
  const pii = decryptPii(emp.pii);
  const id = ids(pii, opts.revealIds);
  const ytd = await payslipYearToDate(emp.id, run);
  const period = periodLabel(run.periodYear, run.periodMonth);
  const money = (v: number) => new Intl.NumberFormat("en-MY", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(v);

  const pdf = await new Promise<Buffer>((resolve, reject) => {
    const doc = new PDFDocument({ size: "A4", margin: 42, info: { Title: `Payslip ${period} — ${p.fullName}`, Author: company.legalName } });
    const chunks: Buffer[] = [];
    doc.on("data", (c: Buffer) => chunks.push(c));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
    const INK = "#16161d";
    const MUTED = "#6c6c76";
    const RULE = "#e4e2dd";
    const L = doc.page.margins.left;
    const W = doc.page.width - L - doc.page.margins.right;

    doc.fillColor(INK).font("Helvetica-Bold").fontSize(14).text(company.legalName, L, 42);
    doc.fillColor(MUTED).font("Helvetica").fontSize(8);
    if (company.registrationNo) doc.text(`Registration no. ${company.registrationNo}`);
    if (company.address) doc.text(company.address, { width: W * 0.6 });
    doc.fillColor(INK).font("Helvetica-Bold").fontSize(18).text("PAYSLIP", L, 42, { width: W, align: "right" });
    doc.fillColor(MUTED).font("Helvetica").fontSize(9).text(period, { width: W, align: "right" }).text(`Paid ${formatDate(run.payDate)}`, { width: W, align: "right" });
    if (run.status === "draft") doc.fillColor("#b52d45").font("Helvetica-Bold").text("DRAFT — not final", { width: W, align: "right" });

    let y = 120;
    doc.moveTo(L, y).lineTo(L + W, y).lineWidth(0.6).strokeColor(RULE).stroke();
    y += 10;
    // Two columns, read across: who and where they work, then their registration numbers.
    const info: [string, string][] = [
      ["Employee", `${p.fullName} (${p.employeeNo})`],
      ["Position", p.position || "—"],
      ["Department", p.department || "—"],
      ["Days paid", `${item.daysPaid} of ${item.daysInMonth}${n(item.unpaidLeaveDays) ? ` · unpaid leave ${n(item.unpaidLeaveDays)} day(s)` : ""}`],
      ["IC / passport", id.identityNo || "—"],
      ["Income tax no.", id.taxNo || "—"],
      ["EPF no.", id.epfNo || "—"],
      ["SOCSO no.", id.socsoNo || "—"],
      ["Bank", pii.bankName ? `${pii.bankName} ${mask(pii.bankAccountNo)}` : p.paymentMethod.replace("_", " ")],
    ];
    const colW = W / 2;
    info.forEach(([k, v], i) => {
      const x = L + (i % 2) * colW;
      const yy = y + Math.floor(i / 2) * 26;
      doc.fillColor(MUTED).font("Helvetica").fontSize(7.5).text(k.toUpperCase(), x, yy, { width: colW - 12, characterSpacing: 0.4 });
      doc.fillColor(INK).font("Helvetica").fontSize(9.5).text(v, x, yy + 9, { width: colW - 12 });
    });
    y += Math.ceil(info.length / 2) * 26 + 8;
    doc.moveTo(L, y).lineTo(L + W, y).strokeColor(RULE).stroke();
    y += 12;

    const earnings = lines.filter((l) => l.kind === "earning" && l.source !== "claim" && l.code !== "REIMBURSE" && n(l.amount) !== 0);
    const reimb = lines.filter((l) => l.kind === "earning" && (l.source === "claim" || l.code === "REIMBURSE"));
    const deductions: [string, number][] = [
      ["EPF", n(item.epfEmployee)],
      ["SOCSO", n(item.socsoEmployee)],
      ["EIS", n(item.eisEmployee)],
      ["LINDUNG 24 Jam", n(item.lindungEmployee)],
      ["PCB / MTD", n(item.pcb)],
      ["Zakat", n(item.zakat)],
      ...lines.filter((l) => l.kind === "deduction").map((l) => [l.description, n(l.amount)] as [string, number]),
    ].filter(([, v]) => v !== 0) as [string, number][];

    const table = (title: string, rows: [string, number][], x: number, width: number, top: number) => {
      doc.fillColor(MUTED).font("Helvetica-Bold").fontSize(8).text(title.toUpperCase(), x, top, { characterSpacing: 0.5 });
      let yy = top + 14;
      for (const [label, v] of rows) {
        const strong = label.startsWith("Total ") || label === "Net pay";
        doc.fillColor(INK).font(strong ? "Helvetica-Bold" : "Helvetica").fontSize(9.5).text(label, x, yy, { width: width - 80 });
        const h = doc.heightOfString(label, { width: width - 80 });
        doc.text(money(v), x + width - 80, yy, { width: 76, align: "right" });
        yy += Math.max(14, h + 3);
      }
      return yy;
    };
    const colGap = 24;
    const half = (W - colGap) / 2;
    const yE = table("Earnings", earnings.map((l) => [l.description, n(l.amount)]), L, half, y);
    const yD = table("Deductions", deductions, L + half + colGap, half, y);
    y = Math.max(yE, yD) + 6;
    doc.moveTo(L, y).lineTo(L + W, y).strokeColor(RULE).stroke();
    y += 8;
    doc.fillColor(INK).font("Helvetica-Bold").fontSize(9.5).text("Gross pay", L, y).text(money(n(item.grossPay)), L + half - 80, y, { width: 76, align: "right" });
    doc.text("Total deductions", L + half + colGap, y).text(money(n(item.totalDeductions)), L + W - 80, y, { width: 76, align: "right" });
    y += 22;
    if (reimb.length) {
      y = table("Reimbursements (not taxable pay)", reimb.map((l) => [l.description, n(l.amount)]), L, W, y) + 6;
    }

    doc.roundedRect(L, y, W, 46, 10).fill("#f7f6f3");
    doc.fillColor(MUTED).font("Helvetica").fontSize(8).text("NET PAY", L + 14, y + 10, { characterSpacing: 0.6 });
    doc.fillColor(INK).font("Helvetica-Bold").fontSize(18).text(`RM ${money(n(item.netPay))}`, L + 14, y + 20);
    y += 62;

    const er: [string, number][] = [
      ["EPF (employer)", n(item.epfEmployer)],
      ["SOCSO (employer)", n(item.socsoEmployer)],
      ["EIS (employer)", n(item.eisEmployer)],
      ["HRD levy", n(item.hrdLevy)],
    ].filter(([, v]) => v !== 0) as [string, number][];
    const erTotal = er.reduce((a, [, v]) => a + v, 0);
    const yEr = table("Employer contributions this month", er.length ? [...er, ["Total employer contributions", erTotal]] : [["None this month", 0]], L, half, y);
    y = yEr + 10;
    doc.moveTo(L, y).lineTo(L + W, y).strokeColor(RULE).stroke();
    y += 12;

    // Year to date: every amount on the payslip, for the employee and the employer.
    const optional = (label: string, v: number): [string, number][] => (v !== 0 ? [[label, v]] : []);
    const ytdEmployee: [string, number][] = [
      ["Gross pay", ytd.grossPay],
      ...(ytd.taxablePay !== ytd.grossPay ? ([["Taxable pay", ytd.taxablePay]] as [string, number][]) : []),
      ["EPF (employee)", ytd.epfEmployee],
      ["SOCSO (employee)", ytd.socsoEmployee],
      ["EIS (employee)", ytd.eisEmployee],
      ...optional("LINDUNG 24 Jam", ytd.lindungEmployee),
      ["PCB / MTD", ytd.pcb],
      ...optional("Zakat", ytd.zakat),
      ["Total deductions", ytd.totalDeductions],
      ["Net pay", ytd.netPay],
    ];
    const ytdEmployer: [string, number][] = [
      ["EPF (employer)", ytd.epfEmployer],
      ["SOCSO (employer)", ytd.socsoEmployer],
      ["EIS (employer)", ytd.eisEmployer],
      ...optional("HRD levy", ytd.hrdLevy),
      ["Total employer contributions", ytd.epfEmployer + ytd.socsoEmployer + ytd.eisEmployer + ytd.hrdLevy],
    ];
    doc.fillColor(INK).font("Helvetica-Bold").fontSize(10).text(`Year to date ${run.periodYear}`, L, y);
    doc.fillColor(MUTED).font("Helvetica").fontSize(7.5).text(`January to ${periodLabel(run.periodYear, run.periodMonth)}, with this employer`, L, y + 13);
    y += 28;
    const yYe = table("Employee", ytdEmployee, L, half, y);
    const yYr = table("Employer", ytdEmployer, L + half + colGap, half, y);
    y = Math.max(yYe, yYr) + 16;
    if (y > doc.page.height - doc.page.margins.bottom - 40) {
      doc.addPage();
      y = doc.page.margins.top;
    }
    doc.fillColor(MUTED).font("Helvetica").fontSize(7.5);
    if (hr.payslipNote) {
      doc.text(hr.payslipNote, L, y, { width: W });
      y = doc.y + 4;
    }
    doc.text(`Computer-generated payslip for ${run.runNo}. Please raise any query with HR within 14 days.`, L, y, { width: W });
    doc.end();
  });
  return { pdf, filename: `Payslip_${run.periodYear}-${String(run.periodMonth).padStart(2, "0")}_${p.employeeNo}.pdf` };
}

/* ───────────── Year end ───────────── */

/** Totals per employee for a calendar year from approved and paid runs. */
export async function yearTotals(year: number, employeeId?: string) {
  const conds = [eq(schema.payrollRuns.periodYear, year), inArray(schema.payrollRuns.status, ["approved", "paid"])];
  if (employeeId) conds.push(eq(schema.payrollItems.employeeId, employeeId));
  const items = await db()
    .select({ item: schema.payrollItems, emp: schema.employees })
    .from(schema.payrollItems)
    .innerJoin(schema.payrollRuns, eq(schema.payrollRuns.id, schema.payrollItems.runId))
    .innerJoin(schema.employees, eq(schema.employees.id, schema.payrollItems.employeeId))
    .where(and(...conds))
    .orderBy(asc(schema.employees.employeeNo));
  const lines = items.length
    ? await db()
        .select({ itemId: schema.payrollItemLines.itemId, code: schema.payrollItemLines.code, kind: schema.payrollItemLines.kind, pcb: schema.payrollItemLines.pcb, source: schema.payrollItemLines.source, amount: schema.payrollItemLines.amount })
        .from(schema.payrollItemLines)
        .where(inArray(schema.payrollItemLines.itemId, items.map((i) => i.item.id)))
    : [];
  const byItem = new Map<string, typeof lines>();
  for (const l of lines) byItem.set(l.itemId, [...(byItem.get(l.itemId) ?? []), l]);
  const out = new Map<string, { emp: (typeof items)[number]["emp"]; months: number; salary: number; otherNormal: number; overtime: number; commission: number; additional: number; exempt: number; epf: number; socso: number; eis: number; lindung: number; pcb: number; cp38: number; zakat: number }>();
  for (const { item, emp } of items) {
    const t = out.get(emp.id) ?? { emp, months: 0, salary: 0, otherNormal: 0, overtime: 0, commission: 0, additional: 0, exempt: 0, epf: 0, socso: 0, eis: 0, lindung: 0, pcb: 0, cp38: 0, zakat: 0 };
    t.months += 1;
    for (const l of byItem.get(item.id) ?? []) {
      const v = toSen(l.amount);
      if (l.kind === "deduction" && l.code === "CP38") t.cp38 += v;
      if (l.kind !== "earning" || l.source === "claim" || l.code === "REIMBURSE") continue;
      if (l.pcb === "exempt") t.exempt += v;
      else if (l.pcb === "additional") t.additional += v;
      else if (l.code === "BASIC" || l.code === "UNPAID") t.salary += v;
      else if (l.code === "OVERTIME") t.overtime += v;
      else if (l.code === "COMMISSION") t.commission += v;
      else t.otherNormal += v;
    }
    t.epf += toSen(item.epfEmployee);
    t.socso += toSen(item.socsoEmployee);
    t.eis += toSen(item.eisEmployee);
    t.lindung += toSen(item.lindungEmployee);
    t.pcb += toSen(item.pcb);
    t.zakat += toSen(item.zakat);
    out.set(emp.id, t);
  }
  return [...out.values()];
}

const EA_NOTE = "Figures for completing the prescribed Borang EA (LHDN). This statement is not the prescribed form. Benefits-in-kind and value of living accommodation are not tracked in the ERP and must be added from your records.";

export async function eaStatement(year: number, employeeId: string, revealIds: boolean): Promise<ReportDoc> {
  const [t] = await yearTotals(year, employeeId);
  if (!t) throw new PayrollError(`No approved payroll for this employee in ${year}`);
  const company = await getSettings("company");
  const hr = await getSettings("hr");
  const pii = decryptPii(t.emp.pii);
  const id = ids(pii, revealIds);
  const rm = (s: number) => s / 100;
  return {
    title: `EA statement data — ${year}`,
    subtitle: `${t.emp.fullName} (${t.emp.employeeNo})`,
    meta: [
      { label: "Employer", value: company.legalName },
      { label: "Employer E no.", value: hr.lhdnEmployerNo || "not set" },
      { label: "Employee", value: t.emp.fullName },
      { label: "IC / passport", value: id.identityNo || "—" },
      { label: "Income tax no.", value: id.taxNo || "—" },
      { label: "EPF no.", value: id.epfNo || "—" },
      { label: "SOCSO no.", value: id.socsoNo || "—" },
      { label: "Employment", value: `${formatDate(t.emp.hireDate)}${t.emp.terminationDate ? ` to ${formatDate(t.emp.terminationDate)}` : ""}` },
      { label: "Months paid", value: String(t.months) },
    ],
    kpis: [
      { label: "Gross remuneration", value: rm(t.salary + t.otherNormal + t.overtime + t.commission + t.additional), format: "money" },
      { label: "PCB / MTD deducted", value: rm(t.pcb), format: "money" },
      { label: "EPF (employee)", value: rm(t.epf), format: "money" },
    ],
    sheets: [
      {
        name: "Employment income",
        columns: [
          { key: "item", label: "Item" },
          { key: "amount", label: "RM", format: "money" },
        ],
        rows: [
          { item: "Gross salary (basic, after unpaid leave)", amount: rm(t.salary) },
          { item: "Overtime", amount: rm(t.overtime) },
          { item: "Commission", amount: rm(t.commission) },
          { item: "Allowances and other regular pay", amount: rm(t.otherNormal) },
          { item: "Bonus, arrears and other additional pay", amount: rm(t.additional) },
          { item: "Tax-exempt payments (not included above)", amount: rm(t.exempt) },
        ],
      },
      {
        name: "Deductions",
        columns: [
          { key: "item", label: "Item" },
          { key: "amount", label: "RM", format: "money" },
        ],
        rows: [
          { item: "Monthly tax deductions (PCB / MTD)", amount: rm(t.pcb) },
          { item: "CP38 deductions", amount: rm(t.cp38) },
          { item: "Zakat paid through payroll", amount: rm(t.zakat) },
          { item: "EPF — employee contribution", amount: rm(t.epf) },
          { item: "SOCSO — employee contribution", amount: rm(t.socso) },
          { item: "EIS — employee contribution", amount: rm(t.eis) },
          { item: "LINDUNG 24 Jam — employee contribution", amount: rm(t.lindung) },
        ],
      },
    ],
    notes: [EA_NOTE],
  };
}

/** One row per employee for the employer's return (Borang E / CP8D). */
export async function cp8dData(year: number, revealIds: boolean): Promise<ReportDoc> {
  const totals = await yearTotals(year);
  const company = await getSettings("company");
  const hr = await getSettings("hr");
  const rm = (s: number) => s / 100;
  return {
    title: `CP8D data — ${year}`,
    meta: [
      { label: "Employer", value: company.legalName },
      { label: "Employer E no.", value: hr.lhdnEmployerNo || "not set" },
      { label: "Employees", value: String(totals.length) },
    ],
    kpis: [],
    sheets: [
      {
        name: "CP8D",
        note: "Working data for Borang E / CP8D submitted through e-Data Praisi. Not the prescribed upload format.",
        columns: [
          { key: "name", label: "Name" },
          { key: "tax", label: "Income tax no." },
          { key: "ic", label: "IC / passport no." },
          { key: "category", label: "MTD category" },
          { key: "children", label: "Child relief units", format: "integer" },
          { key: "gross", label: "Gross remuneration", format: "money" },
          { key: "exempt", label: "Tax-exempt payments", format: "money" },
          { key: "epf", label: "EPF (employee)", format: "money" },
          { key: "zakat", label: "Zakat", format: "money" },
          { key: "pcb", label: "PCB / MTD", format: "money" },
          { key: "cp38", label: "CP38", format: "money" },
        ],
        rows: totals.map((t) => {
          const id = ids(decryptPii(t.emp.pii), revealIds);
          return {
            name: t.emp.fullName,
            tax: id.taxNo,
            ic: id.identityNo,
            category: t.emp.taxResident ? `KA${t.emp.pcbCategory}` : "Non-resident",
            children: t.emp.childReliefUnits,
            gross: rm(t.salary + t.otherNormal + t.overtime + t.commission + t.additional),
            exempt: rm(t.exempt),
            epf: rm(t.epf),
            zakat: rm(t.zakat),
            pcb: rm(t.pcb),
            cp38: rm(t.cp38),
          };
        }),
      },
    ],
    notes: ["Benefits-in-kind are not tracked in the ERP; add them from your records.", "MTD category and child relief units are as currently recorded on each employee."],
  };
}

export { AGENCIES };
