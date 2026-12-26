/**
 * The payment voucher as a PDF, for the tax agent, the auditor or the file. The approval record in the ERP stands in
 * for signatures, so the PDF shows who prepared, approved and paid it, and when, instead of signature boxes.
 */
import PDFDocument from "pdfkit";
import { formatDate } from "@/lib/dates";
import { ringgitInWords } from "@/lib/money-words";
import { toSen } from "@/lib/money";
import { getSettings } from "@/lib/settings";
import { VOUCHER_KINDS, VOUCHER_STATUSES, VoucherError, getVoucher } from "./vouchers";

const money = (v: number) => new Intl.NumberFormat("en-MY", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(v);
const when = (d: Date | null | undefined) =>
  d ? new Intl.DateTimeFormat("en-MY", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kuala_Lumpur" }).format(d) : "";

export async function voucherPdf(id: string): Promise<{ pdf: Buffer; filename: string }> {
  const data = await getVoucher(id);
  if (!data) throw new VoucherError("Payment voucher not found");
  const { v, lines, attachments } = data;
  const company = await getSettings("company");
  const amount = Number(v.amount);

  const pdf = await new Promise<Buffer>((resolve, reject) => {
    const doc = new PDFDocument({ size: "A4", margin: 42, info: { Title: `Payment voucher ${v.voucherNo}`, Author: company.legalName } });
    const chunks: Buffer[] = [];
    doc.on("data", (c: Buffer) => chunks.push(c));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
    const INK = "#16161d";
    const MUTED = "#6c6c76";
    const RULE = "#e4e2dd";
    const RED = "#b52d45";
    const L = doc.page.margins.left;
    const W = doc.page.width - L - doc.page.margins.right;
    const bottom = () => doc.page.height - doc.page.margins.bottom;
    let y = 42;
    const room = (h: number) => {
      if (y + h > bottom()) {
        doc.addPage();
        y = doc.page.margins.top;
      }
    };
    const rule = () => {
      doc.moveTo(L, y).lineTo(L + W, y).lineWidth(0.6).strokeColor(RULE).stroke();
    };
    const heading = (t: string) => {
      room(40);
      doc.fillColor(MUTED).font("Helvetica-Bold").fontSize(8).text(t.toUpperCase(), L, y, { characterSpacing: 0.5 });
      y += 14;
    };

    doc.fillColor(INK).font("Helvetica-Bold").fontSize(14).text(company.legalName, L, y, { width: W * 0.6 });
    doc.fillColor(MUTED).font("Helvetica").fontSize(8);
    if (company.registrationNo) doc.text(`Registration no. ${company.registrationNo}`, { width: W * 0.6 });
    if (company.address) doc.text(company.address, { width: W * 0.6 });
    const leftEnd = doc.y;
    doc.fillColor(INK).font("Helvetica-Bold").fontSize(18).text("PAYMENT VOUCHER", L, 42, { width: W, align: "right" });
    doc.font("Helvetica").fontSize(10).text(v.voucherNo, { width: W, align: "right" });
    doc.fillColor(v.status === "paid" ? INK : RED).font("Helvetica-Bold").fontSize(9).text(v.status === "paid" ? "PAID" : `NOT PAID — ${VOUCHER_STATUSES[v.status].toUpperCase()}`, { width: W, align: "right" });
    y = Math.max(leftEnd, doc.y) + 14;
    rule();
    y += 10;

    const bankLine = [v.payeeBankName, v.payeeAccountName, v.payeeAccountNo].filter(Boolean).join(" · ");
    const info: [string, string][] = [
      ["Pay to", v.payee],
      ["Payment", VOUCHER_KINDS[v.kind]],
      ["Payee's bank", bankLine || (v.kind === "salary" ? "Each employee's account (payroll bank list)" : "—")],
      ["Paid from", v.paymentMethod === "cash" ? "Cash" : data.bankName ? `${data.bankName}${data.bankMasked ? ` (${data.bankMasked})` : ""}` : "—"],
      [v.paidDate ? "Paid on" : "Planned payment date", formatDate(v.paidDate ?? v.plannedDate) || "—"],
      ["Bank reference", v.bankReference || "—"],
    ];
    const colW = W / 2;
    info.forEach(([k, val], i) => {
      const x = L + (i % 2) * colW;
      const yy = y + Math.floor(i / 2) * 28;
      doc.fillColor(MUTED).font("Helvetica").fontSize(7.5).text(k.toUpperCase(), x, yy, { width: colW - 12, characterSpacing: 0.4 });
      doc.fillColor(INK).font("Helvetica").fontSize(9.5).text(val, x, yy + 9, { width: colW - 12, height: 18, ellipsis: true });
    });
    y += Math.ceil(info.length / 2) * 28 + 6;
    rule();
    y += 12;

    heading("Details");
    doc.fillColor(INK).font("Helvetica").fontSize(9.5).text(v.description, L, y, { width: W });
    y = doc.y + 10;

    // Lines: what is paid and the account each is charged to.
    const cAmt = 80;
    const cAcc = 150;
    const cDesc = W - cAmt - cAcc - 12;
    doc.fillColor(MUTED).font("Helvetica-Bold").fontSize(7.5);
    doc.text("PAID FOR", L, y, { width: cDesc }).text("ACCOUNT (DEBIT)", L + cDesc + 6, y, { width: cAcc }).text("RM", L + W - cAmt, y, { width: cAmt, align: "right" });
    y += 12;
    rule();
    y += 6;
    for (const l of lines) {
      const label = l.reference ? `${l.label}\n${l.reference}` : l.label;
      const h = Math.max(doc.font("Helvetica").fontSize(9).heightOfString(label, { width: cDesc }), doc.heightOfString(l.account, { width: cAcc })) + 6;
      room(h);
      doc.fillColor(INK).font("Helvetica").fontSize(9).text(label, L, y, { width: cDesc });
      doc.text(l.account, L + cDesc + 6, y, { width: cAcc });
      doc.text(money(l.amount), L + W - cAmt, y, { width: cAmt, align: "right" });
      y += h;
    }
    rule();
    y += 6;
    doc.font("Helvetica-Bold").fontSize(9.5).text("Total", L, y).text(money(amount), L + W - cAmt, y, { width: cAmt, align: "right" });
    y += 16;
    doc.fillColor(MUTED).font("Helvetica").fontSize(8).text(`Credit: ${v.paymentMethod === "cash" ? "1000 Cash" : data.bankLedger ? `${data.bankLedger} ${data.bankName ?? "Bank"}` : "the bank account paid from"}${data.entryNo ? ` · Journal ${data.entryNo}` : ""}`, L, y, { width: W });
    y = doc.y + 10;

    room(52);
    doc.roundedRect(L, y, W, 44, 8).fill("#f7f6f3");
    doc.fillColor(MUTED).font("Helvetica").fontSize(7.5).text("AMOUNT", L + 12, y + 8, { characterSpacing: 0.5 });
    doc.fillColor(INK).font("Helvetica-Bold").fontSize(15).text(`RM ${money(amount)}`, L + 12, y + 18, { width: 150 });
    doc.font("Helvetica").fontSize(8.5).text(ringgitInWords(toSen(v.amount)), L + 170, y + 10, { width: W - 182, height: 30 });
    y += 58;

    heading("Approval record");
    const approval = v.approvedBy
      ? `${data.approvedByName ?? "—"}, ${when(v.approvedAt)}${v.recordedDirectly ? ` (${v.kind === "claim" ? "approved the claim" : "approved the payroll run"})` : ""}`
      : v.recordedDirectly
        ? v.kind === "expense"
          ? "Recorded as paid (below the petty-cash limit)"
          : "Recorded as paid before payment vouchers were used"
        : v.status === "approved" || v.status === "paid"
          ? v.approvalNote || "No second approval needed under the payment approval rules"
          : "Not yet approved";
    const rec: [string, string][] = [
      ["Prepared by", `${data.preparedByName ?? "—"}${v.submittedAt ? `, submitted ${when(v.submittedAt)}` : `, ${when(v.createdAt)}`}`],
      ["Approved by", approval],
      ...(v.approvalNote && v.approvedBy ? ([["Approver's note", v.approvalNote]] as [string, string][]) : []),
      ...(v.status === "rejected" ? ([["Rejected", `${data.rejectedByName ?? ""}: ${v.rejectionReason ?? ""}`]] as [string, string][]) : []),
      ["Paid by", v.paidBy ? `${data.paidByName ?? "—"}, recorded ${when(v.paidAt)}` : "Not yet paid"],
      ["Bank reconciliation", data.reconciledAt ? `Matched to the bank statement ${formatDate(data.reconciledAt.slice(0, 10))}` : "Not yet matched"],
      ...(v.status === "void" ? ([["Void", `${when(v.voidedAt)}: ${v.voidReason ?? ""}`]] as [string, string][]) : []),
      ...(v.status === "cancelled" ? ([["Cancelled", `${when(v.cancelledAt)}: ${v.cancelReason ?? ""}`]] as [string, string][]) : []),
    ];
    for (const [k, val] of rec) {
      const h = doc.font("Helvetica").fontSize(9).heightOfString(val, { width: W - 130 }) + 5;
      room(h);
      doc.fillColor(MUTED).font("Helvetica").fontSize(8.5).text(k, L, y, { width: 120 });
      doc.fillColor(INK).font("Helvetica").fontSize(9).text(val, L + 130, y, { width: W - 130 });
      y += h;
    }
    y += 8;

    if (attachments.length) {
      heading(`Documents held in the ERP (${attachments.length})`);
      for (const a of attachments) {
        room(14);
        doc.fillColor(INK).font("Helvetica").fontSize(8.5).text(`${a.purpose === "proof" ? "Bank confirmation" : "Supporting"} · ${a.filename} · ${Math.max(1, Math.round(a.sizeBytes / 1024))} KB`, L, y, { width: W });
        y = doc.y + 3;
      }
      y += 6;
    }

    room(30);
    doc.fillColor(MUTED).font("Helvetica").fontSize(7.5).text(
      `Approved electronically in the ERP: the approval record above replaces signatures. Generated ${when(new Date())}.`,
      L,
      y,
      { width: W },
    );
    doc.end();
  });
  return { pdf, filename: `${v.voucherNo}.pdf` };
}
