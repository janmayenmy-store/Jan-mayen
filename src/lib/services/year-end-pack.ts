/**
 * The year-end pack for the tax agent: every report for a financial year, as at its last day, in one Excel
 * workbook or one PDF. Each report is the same document its own page exports, so the pack and the pages agree.
 *
 * Receivables are not included: the receivables ageing is a current view, not one as at a past date; the trial
 * balance and general ledger show 1100 Trade Receivables at the year end.
 */
import { formatDate, formatDateTime, type Period } from "@/lib/dates";
import type { ReportDoc } from "@/lib/export";
import type { Permission } from "@/lib/auth/rbac";
import { listBankAccounts } from "./accounting-queries";
import { bankReconciliationDoc } from "./bank-reconciliation";
import { changesInEquityDoc, retainedEarningsDoc } from "./equity-reports";
import { fixedAssetScheduleDoc } from "./fixed-asset-schedule";
import { generalLedgerDoc } from "./general-ledger";
import { payablesAgeingDoc, purchaseReportDoc } from "./payables-reports";
import { sstDoc } from "./sst-docs";
import { statementDoc } from "./statement-docs";
import { stockValuationDoc } from "./stock-valuation";
import { taxComputation, taxComputationDoc } from "./tax-computation";
import { yearEndStatus } from "./year-end";

export type PackSection = { id: string; title: string; build: () => Promise<ReportDoc> };

/** The reports in the pack, in order. Reports the user may not see are left out. */
export async function packSections(y: Period, can: (p: Permission) => boolean): Promise<PackSection[]> {
  const banks = (await listBankAccounts()).filter((b) => b.isActive);
  const range = { from: y.start, to: y.end };
  const sections: (PackSection | false)[] = [
    { id: "pl", title: "Profit and loss", build: () => statementDoc("pl", y, "last_year") },
    { id: "bs", title: "Balance sheet", build: () => statementDoc("bs", y, "year_end") },
    { id: "cf", title: "Cash flow statement", build: () => statementDoc("cf", y, "last_year") },
    { id: "tb", title: "Trial balance", build: () => statementDoc("tb", y) },
    { id: "soce", title: "Statement of changes in equity", build: () => changesInEquityDoc(y) },
    { id: "re", title: "Retained earnings by year", build: () => retainedEarningsDoc() },
    { id: "fa", title: "Fixed asset schedule", build: () => fixedAssetScheduleDoc(y) },
    { id: "tax", title: "Tax computation", build: async () => taxComputationDoc(await taxComputation(y.end)) },
    ...banks.map((b) => ({ id: `bank-${b.id}`, title: `Bank reconciliation: ${b.name}`, build: () => bankReconciliationDoc(b.id, y.end) })),
    can("inventory.valuation") && { id: "stock", title: "Stock valuation", build: () => stockValuationDoc(y.end) },
    { id: "ap", title: "Payables ageing", build: () => payablesAgeingDoc(y.end) },
    can("purchasing.view") && { id: "purchases", title: "Purchase report", build: () => purchaseReportDoc(y) },
    { id: "sst", title: "SST summary", build: () => sstDoc(y) },
    { id: "gl", title: "General ledger", build: () => generalLedgerDoc(range) },
  ];
  return sections.filter((s): s is PackSection => !!s);
}

export async function yearEndPack(y: Period, can: (p: Permission) => boolean, preparedBy: string) {
  const [sections, status, tax] = await Promise.all([packSections(y, can), yearEndStatus(y.end), taxComputation(y.end)]);
  const docs: ReportDoc[] = [];
  for (const s of sections) docs.push(await s.build());
  const close = status.close;
  const pack = {
    title: `Year-end pack, financial year ended ${formatDate(y.end)}`,
    meta: [
      { label: "Financial year", value: `${formatDate(y.start)} – ${formatDate(y.end)}` },
      { label: "Year of assessment", value: String(tax.yearOfAssessment) },
      {
        label: "Year-end close",
        value: close ? `Closed${close.closedBy ? ` by ${close.closedBy}` : ""} on ${formatDateTime(close.closedAt)}; the period is locked` : "Not closed: figures can still change",
      },
      {
        label: "Tax computation",
        value: tax.record?.status === "final" ? `Final${tax.record.finalisedBy ? `, by ${tax.record.finalisedBy}` : ""}${tax.record.finalisedAt ? ` on ${formatDateTime(tax.record.finalisedAt)}` : ""}` : "Draft: not final",
      },
      { label: "Prepared", value: `${formatDateTime(new Date())} by ${preparedBy}` },
    ],
    notes: [
      "Management accounts produced by the ERP from Shopify, purchasing, inventory, payroll and expense records. They are not statutory financial statements.",
      "Receivables ageing is not included: it is a current view, not one as at the year end. The trial balance and general ledger show trade receivables at the year end.",
      ...(close ? [] : ["The year is not closed, so the figures can still change. Close it from Accounting → Year-end before sending the pack."]),
      ...(tax.record?.status === "final" ? [] : ["The tax computation is a draft. Its open points are listed in its own section."]),
    ],
  };
  return { pack, docs };
}
