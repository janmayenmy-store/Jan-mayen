/**
 * A printable copy of an e-Invoice for the buyer or the files. Once LHDN has validated the document it carries
 * the LHDN UUID, the validation date and time, and a QR code of the validation link
 * ({portal}/{uuid}/share/{longId}), as the SDK describes. Before that it is marked as not yet validated.
 */
import PDFDocument from "pdfkit";
import QRCode from "qrcode";
import { codeName, KIND_LABELS, type EinvoiceKind } from "./codes";
import { computeTotals, type EinvoiceDocument, type EinvoiceParty } from "./model";

export type PdfInput = {
  doc: EinvoiceDocument;
  status: string;
  externalUuid: string | null;
  issuedAt: Date | null;
  validatedAt: Date | null;
  validationLink: string | null;
};

const INK = "#16161d";
const MUTED = "#6c6c76";
const RULE = "#e4e2dd";
const fmt = (sen: number) => new Intl.NumberFormat("en-MY", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(sen / 100);
const when = (d: Date | null) => (d ? `${d.toISOString().slice(0, 10)} ${d.toISOString().slice(11, 19)} UTC` : "—");

function partyLines(p: EinvoiceParty) {
  const a = p.address;
  return [
    p.name,
    `TIN ${p.tin || "—"} · ${p.idType} ${p.idNumber || "—"}`,
    p.sstNo && p.sstNo !== "NA" ? `SST ${p.sstNo}` : null,
    [a.line0, a.line1, a.line2].filter((l) => l && l !== "NA").join(", ") || null,
    [a.postcode, a.city, a.state && a.state !== "17" ? codeName("states", a.state) : null, a.country].filter(Boolean).join(" ") || null,
    [p.phone && p.phone !== "NA" ? p.phone : null, p.email || null].filter(Boolean).join(" · ") || null,
  ].filter(Boolean) as string[];
}

export async function einvoicePdf(input: PdfInput): Promise<Buffer> {
  const { doc } = input;
  const totals = computeTotals(doc);
  const qr = input.validationLink ? await QRCode.toBuffer(input.validationLink, { margin: 1, width: 220, errorCorrectionLevel: "M" }) : null;

  return new Promise<Buffer>((resolve, reject) => {
    const pdf = new PDFDocument({ size: "A4", margin: 42, info: { Title: `${KIND_LABELS[doc.kind as EinvoiceKind]} ${doc.codeNumber}`, Author: doc.supplier.name } });
    const chunks: Buffer[] = [];
    pdf.on("data", (c: Buffer) => chunks.push(c));
    pdf.on("end", () => resolve(Buffer.concat(chunks)));
    pdf.on("error", reject);
    const L = pdf.page.margins.left;
    const W = pdf.page.width - L - pdf.page.margins.right;

    // Header: issuer on the left, document on the right.
    pdf.fillColor(INK).font("Helvetica-Bold").fontSize(13).text(doc.supplier.name, L, 42, { width: W * 0.55 });
    pdf.fillColor(MUTED).font("Helvetica").fontSize(8);
    for (const line of partyLines(doc.supplier).slice(1)) pdf.text(line, { width: W * 0.55 });
    pdf.fillColor(INK).font("Helvetica-Bold").fontSize(16).text(KIND_LABELS[doc.kind as EinvoiceKind].toUpperCase(), L, 42, { width: W, align: "right" });
    pdf.fillColor(MUTED).font("Helvetica").fontSize(9).text(`No. ${doc.codeNumber}`, { width: W, align: "right" });
    if (input.status !== "valid") pdf.fillColor("#b52d45").font("Helvetica-Bold").text(input.status === "cancelled" ? "CANCELLED" : "NOT YET VALIDATED BY LHDN", { width: W, align: "right" });

    let y = Math.max(pdf.y, 130) + 8;
    pdf.moveTo(L, y).lineTo(L + W, y).lineWidth(0.6).strokeColor(RULE).stroke();
    y += 10;

    const info: [string, string][] = [
      ["LHDN UUID", input.externalUuid ?? "—"],
      ["Issued", when(input.issuedAt)],
      ["Validated", when(input.validatedAt)],
      ["Currency", doc.exchangeRate ? `${doc.currency} (1 ${doc.currency} = ${doc.exchangeRate} MYR)` : doc.currency],
      ...(doc.billingPeriod ? [["Billing period", `${doc.billingPeriod.start} to ${doc.billingPeriod.end}`] as [string, string]] : []),
      ...(doc.billReference ? [["Reference", doc.billReference] as [string, string]] : []),
      ...(doc.references.length ? [["Original e-Invoice", doc.references.map((r) => `${r.codeNumber} (${r.uuid})`).join(", ")] as [string, string]] : []),
    ];
    const infoW = qr ? W - 120 : W;
    info.forEach(([k, v], i) => {
      const x = L + (i % 2) * (infoW / 2);
      const yy = y + Math.floor(i / 2) * 24;
      pdf.fillColor(MUTED).font("Helvetica").fontSize(7.5).text(k.toUpperCase(), x, yy, { width: infoW / 2 - 10, characterSpacing: 0.4 });
      pdf.fillColor(INK).font("Helvetica").fontSize(9).text(v, x, yy + 9, { width: infoW / 2 - 10 });
    });
    if (qr) {
      pdf.image(qr, L + W - 104, y - 2, { width: 104 });
      pdf.fillColor(MUTED).font("Helvetica").fontSize(6.5).text("Scan to validate with LHDN", L + W - 110, y + 104, { width: 116, align: "center" });
    }
    y += Math.max(Math.ceil(info.length / 2) * 24, qr ? 120 : 0) + 6;

    pdf.fillColor(MUTED).font("Helvetica-Bold").fontSize(7.5).text("BUYER", L, y, { characterSpacing: 0.5 });
    pdf.fillColor(INK).font("Helvetica").fontSize(9);
    for (const line of partyLines(doc.buyer)) pdf.text(line, L, pdf.y + 1, { width: W });
    y = pdf.y + 12;

    // Lines
    const cols = [
      { label: "#", w: 22, align: "left" as const },
      { label: "Description", w: W - 22 - 46 - 66 - 60 - 52 - 66, align: "left" as const },
      { label: "Qty", w: 46, align: "right" as const },
      { label: "Unit price", w: 66, align: "right" as const },
      { label: "Discount", w: 60, align: "right" as const },
      { label: "Tax", w: 52, align: "right" as const },
      { label: "Amount", w: 66, align: "right" as const },
    ];
    const row = (cells: string[], bold = false) => {
      let x = L;
      const h = Math.max(...cells.map((c, i) => pdf.font(bold ? "Helvetica-Bold" : "Helvetica").fontSize(8.5).heightOfString(c, { width: cols[i].w - 4 })));
      if (y + h > pdf.page.height - 90) {
        pdf.addPage();
        y = 42;
      }
      cells.forEach((c, i) => {
        pdf.fillColor(INK).font(bold ? "Helvetica-Bold" : "Helvetica").fontSize(8.5).text(c, x + 2, y, { width: cols[i].w - 4, align: cols[i].align });
        x += cols[i].w;
      });
      y += h + 5;
    };
    pdf.moveTo(L, y).lineTo(L + W, y).strokeColor(RULE).stroke();
    y += 5;
    row(cols.map((c) => c.label), true);
    pdf.moveTo(L, y - 2).lineTo(L + W, y - 2).strokeColor(RULE).stroke();
    doc.lines.forEach((l, i) =>
      row([String(i + 1), `${l.description}${l.classifications.length ? `\nClass ${l.classifications.join(", ")}` : ""}`, String(l.quantity), l.unitPrice, l.discountSen ? fmt(l.discountSen) : "—", l.taxSen ? fmt(l.taxSen) : `— (${l.taxType})`, fmt(l.totalExcludingTaxSen)]),
    );
    pdf.moveTo(L, y).lineTo(L + W, y).strokeColor(RULE).stroke();
    y += 8;

    const total = (label: string, sen: number, bold = false) => {
      pdf.fillColor(bold ? INK : MUTED).font(bold ? "Helvetica-Bold" : "Helvetica").fontSize(bold ? 10 : 9).text(label, L + W - 260, y, { width: 170, align: "right" });
      pdf.fillColor(INK).text(`${doc.currency} ${fmt(sen)}`, L + W - 90, y, { width: 90, align: "right" });
      y += bold ? 16 : 13;
    };
    total("Total excluding tax", totals.excludingTaxSen);
    for (const t of totals.taxSubtotals) if (t.taxSen) total(`Tax ${t.taxType} ${codeName("taxTypes", t.taxType) ?? ""}`, t.taxSen);
    total("Total including tax", totals.includingTaxSen);
    if (totals.roundingSen) total("Rounding", totals.roundingSen);
    total("Amount payable", totals.payableSen, true);

    if (input.validationLink) {
      y += 10;
      pdf.fillColor(MUTED).font("Helvetica").fontSize(7.5).text(`Validation link: ${input.validationLink}`, L, y, { width: W });
    }
    pdf.fillColor(MUTED).font("Helvetica").fontSize(7).text("This is a visual copy of the e-Invoice held by LHDN MyInvois.", L, pdf.page.height - 60, { width: W, align: "center" });
    pdf.end();
  });
}
