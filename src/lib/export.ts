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

type XlsxDoc = Pick<ReportDoc, "title" | "meta" | "sheets" | "notes"> & { kpis?: Kpi[]; subtitle?: string };

/** A sheet name Excel accepts (31 characters, no []:*?/\), unique within the workbook. */
function sheetName(raw: string, used: Set<string>): string {
  const clean = raw.replace(/[\\/?*[\]:]/g, " ").trim() || "Sheet";
  let name = clean.slice(0, 31);
  for (let i = 2; used.has(name.toLowerCase()); i++) name = `${clean.slice(0, 31 - String(i).length - 1)} ${i}`;
  used.add(name.toLowerCase());
  return name;
}

/** Adds a report's summary sheet (if it has one) and its tables; `prefix` goes before each sheet name. */
function addDocSheets(wb: ExcelJS.Workbook, doc: XlsxDoc, used: Set<string>, prefix = "", summaryName = "Summary"): string[] {
  const names: string[] = [];
  if (doc.kpis?.length || doc.meta.length || doc.notes.length) {
    const name = sheetName(`${prefix}${summaryName}`, used);
    names.push(name);
    const ws = wb.addWorksheet(name);
    ws.addRow([doc.title]).font = { bold: true, size: 14 };
    if (doc.subtitle) ws.addRow([doc.subtitle]).font = { color: { argb: "FF6B6B6B" } };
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
  for (const sheet of doc.sheets) {
    const name = sheetName(`${prefix}${sheet.name}`, used);
    names.push(name);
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
  return names;
}

function newWorkbook() {
  const wb = new ExcelJS.Workbook();
  wb.creator = "JAN MAYEN ERP";
  wb.created = new Date();
  return wb;
}

export async function toXlsx(doc: XlsxDoc): Promise<Buffer> {
  const wb = newWorkbook();
  addDocSheets(wb, doc, new Set());
  return Buffer.from(await wb.xlsx.writeBuffer());
}

/** What a report in a pack covers: its subtitle, else its first detail (normally the period or the as-at date). */
function packBasis(doc: XlsxDoc) {
  if (doc.subtitle) return doc.subtitle;
  const m = doc.meta[0];
  return m ? `${m.label}: ${m.value}` : "";
}

/** A pack of reports in one workbook: a contents sheet, then each report's sheets numbered "01 …", "02 …". */
export async function toXlsxPack(pack: { title: string; meta: { label: string; value: string }[]; notes?: string[] }, docs: XlsxDoc[]): Promise<Buffer> {
  const wb = newWorkbook();
  const used = new Set<string>(["contents"]);
  const contents = wb.addWorksheet("Contents");
  const entries = docs.map((d, i) => {
    const n = String(i + 1).padStart(2, "0");
    return { n, doc: d, sheets: addDocSheets(wb, d, used, `${n} `) };
  });
  contents.addRow([pack.title]).font = { bold: true, size: 14 };
  for (const m of pack.meta) contents.addRow([m.label, m.value]);
  contents.addRow([]);
  const h = contents.addRow(["No.", "Report", "Basis", "Sheets"]);
  h.font = { bold: true };
  for (const e of entries) contents.addRow([e.n, e.doc.title, packBasis(e.doc), e.sheets.join(", ")]);
  if (pack.notes?.length) {
    contents.addRow([]);
    for (const n of pack.notes) contents.addRow([n]).font = { italic: true, color: { argb: "FF6B6B6B" } };
  }
  contents.getColumn(1).width = 8;
  contents.getColumn(2).width = 40;
  contents.getColumn(3).width = 50;
  contents.getColumn(4).width = 80;
  return Buffer.from(await wb.xlsx.writeBuffer());
}

const INK = "#141414";
const MUTED = "#6b6b6b";
const RULE = "#d9d6d1";
type Pdf = InstanceType<typeof PDFDocument>;

function newPdf(title: string): { pdf: Pdf; done: Promise<Buffer> } {
  const pdf = new PDFDocument({ size: "A4", margin: 42, info: { Title: title, Author: "JAN MAYEN ERP" }, bufferPages: true });
  const chunks: Buffer[] = [];
  const done = new Promise<Buffer>((resolve, reject) => {
    pdf.on("data", (c: Buffer) => chunks.push(c));
    pdf.on("end", () => resolve(Buffer.concat(chunks)));
    pdf.on("error", reject);
  });
  return { pdf, done };
}

/** Draws a report from the current position: title, metadata, KPI grid, tables, notes. */
function drawDoc(pdf: Pdf, doc: ReportDoc) {
  const left = pdf.page.margins.left;
  const width = pdf.page.width - left - pdf.page.margins.right;
  const bottom = () => pdf.page.height - pdf.page.margins.bottom;
  const ensure = (h: number) => {
    if (pdf.y + h > bottom()) pdf.addPage();
  };

  pdf.fillColor(MUTED).font("Helvetica").fontSize(8).text("JAN MAYEN", left, pdf.page.margins.top, { characterSpacing: 2 });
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
    if (sheet.pdfRows === 0) {
      pdf.fillColor(MUTED).font("Helvetica").fontSize(8.5).text(`${sheet.rows.length} row${sheet.rows.length === 1 ? "" : "s"}, in the Excel export only.`);
      pdf.moveDown(0.8);
      continue;
    }
    const cols = sheet.columns.slice(0, 7);
    const weights = cols.map((c) => (c.format === "text" || !c.format ? 2.2 : 1));
    const totalW = weights.reduce((a, b) => a + b, 0);
    const widths = weights.map((w) => (w / totalW) * width);
    const drawHeader = () => {
      const y = pdf.y;
      // A long label wraps; the rule goes below the tallest one.
      const labelH = Math.max(...cols.map((c, i) => pdf.font("Helvetica-Bold").fontSize(7).heightOfString(c.label.toUpperCase(), { width: widths[i] - 4 })));
      let x = left;
      cols.forEach((c, i) => {
        pdf.fillColor(MUTED).font("Helvetica-Bold").fontSize(7).text(c.label.toUpperCase(), x, y, { width: widths[i] - 4, align: c.format && c.format !== "text" ? "right" : "left" });
        x += widths[i];
      });
      pdf.y = y + Math.max(12, labelH + 3);
      pdf.moveTo(left, pdf.y).lineTo(left + width, pdf.y).lineWidth(0.5).strokeColor(RULE).stroke();
      pdf.y += 3;
    };
    drawHeader();
    const pdfRows = sheet.pdfRows ?? 60;
    for (const r of sheet.rows.slice(0, pdfRows)) {
      const texts = cols.map((c) => formatValue(r[c.key], c.format));
      // Measure in the face the row is drawn in: bold text is wider and can wrap onto more lines.
      const face = r.kind === "total" || r.kind === "heading" ? "Helvetica-Bold" : "Helvetica";
      const h = Math.max(...texts.map((t, i) => pdf.font(face).fontSize(8).heightOfString(t, { width: widths[i] - 4 }))) + 3;
      if (pdf.y + h > bottom()) {
        pdf.addPage();
        drawHeader();
      }
      const y = pdf.y;
      let x = left;
      texts.forEach((t, i) => {
        pdf.fillColor(INK).font(face).fontSize(8).text(t, x, y, { width: widths[i] - 4, align: cols[i].format && cols[i].format !== "text" ? "right" : "left" });
        x += widths[i];
      });
      pdf.y = y + h;
    }
    pdf.x = left;
    if (sheet.rows.length > pdfRows) pdf.fillColor(MUTED).font("Helvetica").fontSize(7.5).text(`Showing ${pdfRows} of ${sheet.rows.length} rows. The Excel export contains all rows.`);
    if (sheet.columns.length > 7) pdf.fillColor(MUTED).font("Helvetica").fontSize(7.5).text("Some columns are only in the Excel export.");
    if (sheet.note) pdf.fillColor(MUTED).font("Helvetica-Oblique").fontSize(7.5).text(sheet.note, { width });
    pdf.moveDown(0.9);
  }

  if (doc.notes.length) {
    ensure(40);
    pdf.x = left;
    pdf.fillColor(INK).font("Helvetica-Bold").fontSize(10).text("Data notes");
    pdf.moveDown(0.2);
    for (const n of doc.notes) pdf.fillColor(MUTED).font("Helvetica").fontSize(8).text(`• ${n}`, { width });
  }
}

/** Writes "label · page i of n" at the foot of every page; `label` may depend on the page. */
function drawFooters(pdf: Pdf, label: (page: number) => string) {
  const range = pdf.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i++) {
    pdf.switchToPage(i);
    const left = pdf.page.margins.left;
    const width = pdf.page.width - left - pdf.page.margins.right;
    pdf.page.margins.bottom = 0; // footer sits inside the bottom margin; avoid an automatic page break
    pdf.fillColor(MUTED).font("Helvetica").fontSize(7).text(`${label(i)} · page ${i + 1} of ${range.count}`, left, pdf.page.height - 30, { width, align: "right", lineBreak: false });
  }
}

/** A4 PDF in the ERP's monochrome style: title, metadata, KPI grid, tables, notes. */
export function toPdf(doc: ReportDoc): Promise<Buffer> {
  const { pdf, done } = newPdf(doc.title);
  drawDoc(pdf, doc);
  drawFooters(pdf, () => doc.title);
  pdf.end();
  return done;
}

/** A pack of reports in one PDF: a contents page with each report's first page, then each report from a new page. */
export function toPdfPack(pack: { title: string; meta: { label: string; value: string }[]; notes?: string[] }, docs: ReportDoc[]): Promise<Buffer> {
  const { pdf, done } = newPdf(pack.title);
  const starts: number[] = [];
  for (const d of docs) {
    pdf.addPage();
    starts.push(pdf.bufferedPageRange().count - 1);
    drawDoc(pdf, d);
  }
  const titleAt = (page: number) => {
    let k = -1;
    starts.forEach((s, i) => {
      if (s <= page) k = i;
    });
    return k < 0 ? pack.title : `${pack.title} · ${docs[k].title}`;
  };

  pdf.switchToPage(0);
  const left = pdf.page.margins.left;
  const width = pdf.page.width - left - pdf.page.margins.right;
  pdf.fillColor(MUTED).font("Helvetica").fontSize(8).text("JAN MAYEN", left, pdf.page.margins.top, { characterSpacing: 2 });
  pdf.moveDown(0.6);
  pdf.fillColor(INK).font("Helvetica-Bold").fontSize(20).text(pack.title);
  pdf.moveDown(0.5);
  for (const m of pack.meta) pdf.fillColor(MUTED).font("Helvetica").fontSize(9).text(`${m.label}: `, { continued: true }).fillColor(INK).text(m.value);
  pdf.moveDown(1);
  pdf.fillColor(INK).font("Helvetica-Bold").fontSize(11).text("Contents");
  pdf.moveDown(0.4);
  docs.forEach((d, i) => {
    const y = pdf.y;
    pdf.fillColor(INK).font("Helvetica").fontSize(9).text(`${String(i + 1).padStart(2, "0")}  ${d.title}`, left, y, { width: width - 60 });
    const after = pdf.y;
    pdf.fillColor(INK).font("Helvetica").fontSize(9).text(`page ${starts[i] + 1}`, left + width - 60, y, { width: 60, align: "right" });
    pdf.y = after;
    if (d.subtitle) pdf.fillColor(MUTED).font("Helvetica").fontSize(7.5).text(`      ${d.subtitle}`, left, pdf.y, { width: width - 60 });
    pdf.moveDown(0.25);
  });
  if (pack.notes?.length) {
    pdf.moveDown(0.8);
    for (const n of pack.notes) pdf.fillColor(MUTED).font("Helvetica").fontSize(8).text(`• ${n}`, left, pdf.y, { width });
  }
  drawFooters(pdf, titleAt);
  pdf.end();
  return done;
}
