/**
 * Table exports shared by every module: CSV, Excel (XLSX) and PDF.
 * A "sheet" is a titled table with typed columns, so the same data renders identically in each format.
 */
import ExcelJS from "exceljs";
import PDFDocument from "pdfkit";

export type Format = "text" | "money" | "number" | "percent" | "date" | "datetime" | "integer";
export type Column = { key: string; label: string; format?: Format; width?: number };
export type Sheet = {
  name: string;
  columns: Column[];
  rows: Record<string, unknown>[];
  note?: string;
  /** Most rows the PDF prints (default 60); the CSV and Excel exports always hold every row. */
  pdfRows?: number;
};
export type Kpi = { label: string; value: number | null; previous?: number | null; format: Format; note?: string };
export type ReportDoc = {
  title: string;
  subtitle?: string;
  meta: { label: string; value: string }[];
  kpis: Kpi[];
  sheets: Sheet[];
  notes: string[];
};

const money = new Intl.NumberFormat("en-MY", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const integer = new Intl.NumberFormat("en-MY", { maximumFractionDigits: 0 });
const decimal = new Intl.NumberFormat("en-MY", { maximumFractionDigits: 2 });

export function formatValue(v: unknown, f: Format = "text"): string {
  if (v === null || v === undefined || v === "") return "—";
  switch (f) {
    case "money": {
      const n = Number(v);
      return `RM ${money.format(Math.abs(n) < 0.005 ? 0 : n)}`;
    }
    case "integer":
      return integer.format(Number(v));
    case "number":
      return decimal.format(Number(v));
    case "percent":
      return `${(Number(v) * 100).toFixed(1)}%`;
    case "date":
      return String(v).slice(0, 10);
    case "datetime":
      return new Date(String(v)).toISOString().replace("T", " ").slice(0, 16);
    default:
      return String(v);
  }
}

/** Raw value for CSV/XLSX cells: numbers stay numbers; percentages stay fractions in XLSX. */
function cellValue(v: unknown, f: Format = "text"): string | number | Date | null {
  if (v === null || v === undefined || v === "") return null;
  if (f === "money" || f === "number" || f === "integer" || f === "percent") {
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }
  if (f === "date" || f === "datetime") return String(v);
  return String(v);
}

/** Spreadsheet apps execute cells that start with these characters; prefix text cells with an apostrophe. */
const FORMULA_START = /^[=+\-@\t\r]/;
const safeText = (s: string) => (FORMULA_START.test(s) ? `'${s}` : s);

export function toCsv(sheet: Sheet): string {
  const esc = (s: string) => (/[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
  const header = sheet.columns.map((c) => esc(c.label)).join(",");
  const lines = sheet.rows.map((r) =>
    sheet.columns
      .map((c) => {
        const v = cellValue(r[c.key], c.format);
        if (v === null) return "";
        if (typeof v === "number") return c.format === "percent" ? String(Math.round(v * 10000) / 100) : String(v);
        return esc(safeText(String(v)));
      })
      .join(","),
  );
  // BOM so Excel opens UTF-8 (customer names, en dashes) correctly.
  return "\uFEFF" + [header, ...lines].join("\r\n") + "\r\n";
}

const XLSX_FORMATS: Partial<Record<Format, string>> = {
  money: '"RM" #,##0.00;[Red]-"RM" #,##0.00',
  integer: "#,##0",
  number: "#,##0.00",
  percent: "0.0%",
};

export async function toXlsx(doc: Pick<ReportDoc, "title" | "meta" | "sheets" | "notes"> & { kpis?: Kpi[] }): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = "JAN MAYEN ERP";
  wb.created = new Date();
  if (doc.kpis?.length || doc.meta.length || doc.notes.length) {
    const ws = wb.addWorksheet("Summary");
    ws.addRow([doc.title]).font = { bold: true, size: 14 };
    for (const m of doc.meta) ws.addRow([m.label, m.value]);
    ws.addRow([]);
    if (doc.kpis?.length) {
      const h = ws.addRow(["Metric", "Value", "Previous period", "Change"]);
      h.font = { bold: true };
      for (const k of doc.kpis) {
        const change = k.value !== null && k.previous !== null && k.previous !== undefined && k.previous !== 0 ? (k.value - k.previous) / Math.abs(k.previous) : null;
        const row = ws.addRow([k.label, k.value, k.previous ?? null, change]);
        const fmt = XLSX_FORMATS[k.format];
        if (fmt) {
          row.getCell(2).numFmt = fmt;
          row.getCell(3).numFmt = fmt;
        }
        row.getCell(4).numFmt = "0.0%";
      }
      ws.addRow([]);
    }
    for (const n of doc.notes) ws.addRow([n]).font = { italic: true, color: { argb: "FF6B6B6B" } };
    ws.getColumn(1).width = 38;
    ws.getColumn(2).width = 18;
    ws.getColumn(3).width = 18;
    ws.getColumn(4).width = 12;
  }
  const used = new Set<string>();
  for (const sheet of doc.sheets) {
    let name = sheet.name.replace(/[\\/?*[\]:]/g, " ").slice(0, 31) || "Sheet";
    for (let i = 2; used.has(name); i++) name = `${sheet.name.slice(0, 28)} ${i}`;
    used.add(name);
    const ws = wb.addWorksheet(name);
    ws.columns = sheet.columns.map((c) => ({ header: c.label, key: c.key, width: c.width ?? Math.min(Math.max(c.label.length + 4, c.format === "text" ? 24 : 14), 60) }));
    ws.getRow(1).font = { bold: true };
    ws.views = [{ state: "frozen", ySplit: 1 }];
    for (const r of sheet.rows) {
      const values: Record<string, unknown> = {};
      for (const c of sheet.columns) {
        const v = cellValue(r[c.key], c.format);
        values[c.key] = typeof v === "string" ? safeText(v) : v;
      }
      const row = ws.addRow(values);
      if (r.kind === "total" || r.kind === "heading") row.font = { bold: true };
    }
    sheet.columns.forEach((c, i) => {
      const fmt = c.format && XLSX_FORMATS[c.format];
      if (fmt) ws.getColumn(i + 1).numFmt = fmt;
    });
    if (sheet.note) {
      ws.addRow([]);
      ws.addRow([sheet.note]).font = { italic: true, color: { argb: "FF6B6B6B" } };
    }
  }
  return Buffer.from(await wb.xlsx.writeBuffer());
}

/** A4 PDF in the ERP's monochrome style: title, metadata, KPI grid, tables, notes. */
export function toPdf(doc: ReportDoc): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const pdf = new PDFDocument({ size: "A4", margin: 42, info: { Title: doc.title, Author: "JAN MAYEN ERP" }, bufferPages: true });
    const chunks: Buffer[] = [];
    pdf.on("data", (c: Buffer) => chunks.push(c));
    pdf.on("end", () => resolve(Buffer.concat(chunks)));
    pdf.on("error", reject);

    const INK = "#141414";
    const MUTED = "#6b6b6b";
    const RULE = "#d9d6d1";
    const left = pdf.page.margins.left;
    const width = pdf.page.width - left - pdf.page.margins.right;
    const bottom = () => pdf.page.height - pdf.page.margins.bottom;
    const ensure = (h: number) => {
      if (pdf.y + h > bottom()) pdf.addPage();
    };

    pdf.fillColor(MUTED).font("Helvetica").fontSize(8).text("JAN MAYEN", left, 42, { characterSpacing: 2 });
    pdf.moveDown(0.6);
    pdf.fillColor(INK).font("Helvetica-Bold").fontSize(18).text(doc.title);
    if (doc.subtitle) pdf.fillColor(MUTED).font("Helvetica").fontSize(10).text(doc.subtitle);
    pdf.moveDown(0.5);
    for (const m of doc.meta) {
      pdf.fillColor(MUTED).font("Helvetica").fontSize(8).text(`${m.label}: `, { continued: true }).fillColor(INK).text(m.value);
    }
    pdf.moveDown(0.8);

    if (doc.kpis.length) {
      const cols = 3;
      const cellW = width / cols;
      const cellH = 46;
      for (let i = 0; i < doc.kpis.length; i += cols) {
        ensure(cellH + 6);
        const y = pdf.y;
        doc.kpis.slice(i, i + cols).forEach((k, j) => {
          const x = left + j * cellW;
          pdf.moveTo(x, y).lineTo(x + cellW - 8, y).lineWidth(0.5).strokeColor(RULE).stroke();
          pdf.fillColor(MUTED).font("Helvetica").fontSize(7.5).text(k.label.toUpperCase(), x, y + 6, { width: cellW - 12, characterSpacing: 0.5 });
          pdf.fillColor(INK).font("Helvetica-Bold").fontSize(13).text(formatValue(k.value, k.format), x, y + 17, { width: cellW - 12 });
          if (k.previous !== undefined) {
            const ch = k.value !== null && k.previous !== null && k.previous !== 0 ? (k.value - k.previous) / Math.abs(k.previous) : null;
            const txt = ch === null ? `prev. ${formatValue(k.previous, k.format)}` : `${ch >= 0 ? "+" : ""}${(ch * 100).toFixed(1)}% vs prev. ${formatValue(k.previous, k.format)}`;
            pdf.fillColor(MUTED).font("Helvetica").fontSize(7).text(txt, x, y + 33, { width: cellW - 12 });
          }
        });
        pdf.y = y + cellH;
      }
      pdf.x = left;
      pdf.moveDown(0.6);
    }

    for (const sheet of doc.sheets) {
      ensure(60);
      pdf.x = left;
      pdf.fillColor(INK).font("Helvetica-Bold").fontSize(11).text(sheet.name);
      pdf.moveDown(0.3);
      if (!sheet.rows.length) {
        pdf.fillColor(MUTED).font("Helvetica").fontSize(8.5).text("No records for this period.");
        pdf.moveDown(0.8);
        continue;
      }
      const cols = sheet.columns.slice(0, 7);
      const weights = cols.map((c) => (c.format === "text" || !c.format ? 2.2 : 1));
      const totalW = weights.reduce((a, b) => a + b, 0);
      const widths = weights.map((w) => (w / totalW) * width);
      const drawHeader = () => {
        const y = pdf.y;
        let x = left;
        cols.forEach((c, i) => {
          pdf.fillColor(MUTED).font("Helvetica-Bold").fontSize(7).text(c.label.toUpperCase(), x, y, { width: widths[i] - 4, align: c.format && c.format !== "text" ? "right" : "left" });
          x += widths[i];
        });
        pdf.y = y + 12;
        pdf.moveTo(left, pdf.y).lineTo(left + width, pdf.y).lineWidth(0.5).strokeColor(RULE).stroke();
        pdf.y += 3;
      };
      drawHeader();
      const pdfRows = sheet.pdfRows ?? 60;
      for (const r of sheet.rows.slice(0, pdfRows)) {
        const texts = cols.map((c) => formatValue(r[c.key], c.format));
        const h = Math.max(...texts.map((t, i) => pdf.font("Helvetica").fontSize(8).heightOfString(t, { width: widths[i] - 4 }))) + 3;
        if (pdf.y + h > bottom()) {
          pdf.addPage();
          drawHeader();
        }
        const y = pdf.y;
        let x = left;
        const face = r.kind === "total" || r.kind === "heading" ? "Helvetica-Bold" : "Helvetica";
        texts.forEach((t, i) => {
          pdf.fillColor(INK).font(face).fontSize(8).text(t, x, y, { width: widths[i] - 4, align: cols[i].format && cols[i].format !== "text" ? "right" : "left" });
          x += widths[i];
        });
        pdf.y = y + h;
      }
      pdf.x = left;
      if (sheet.rows.length > pdfRows) pdf.fillColor(MUTED).font("Helvetica").fontSize(7.5).text(`Showing ${pdfRows} of ${sheet.rows.length} rows. The Excel export contains all rows.`);
      if (sheet.columns.length > 7) pdf.fillColor(MUTED).font("Helvetica").fontSize(7.5).text("Some columns are only in the Excel export.");
      if (sheet.note) pdf.fillColor(MUTED).font("Helvetica-Oblique").fontSize(7.5).text(sheet.note);
      pdf.moveDown(0.9);
    }

    if (doc.notes.length) {
      ensure(40);
      pdf.x = left;
      pdf.fillColor(INK).font("Helvetica-Bold").fontSize(10).text("Data notes");
      pdf.moveDown(0.2);
      for (const n of doc.notes) pdf.fillColor(MUTED).font("Helvetica").fontSize(8).text(`• ${n}`, { width });
    }

    const range = pdf.bufferedPageRange();
    for (let i = range.start; i < range.start + range.count; i++) {
      pdf.switchToPage(i);
      pdf.page.margins.bottom = 0; // footer sits inside the bottom margin; avoid an automatic page break
      pdf.fillColor(MUTED).font("Helvetica").fontSize(7).text(`${doc.title} · page ${i + 1} of ${range.count}`, left, pdf.page.height - 30, { width, align: "right", lineBreak: false });
    }
    pdf.end();
  });
}
