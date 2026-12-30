// Export builders: CSV (with customizable header/footer lines), Excel (.xlsx) and PDF.
// Monthly attendance uses the classic register layout: title band, No. | Location |
// Name | Surname | days 1-31 | per-code count columns (P, L, A, FP, HA, HP, LV, S, TA, TC).
import fs from 'node:fs';
import ExcelJS from 'exceljs';
import PDFDocument from 'pdfkit';
import { bad } from '../core/errors.js';
import { CODES } from '../core/statuses.js';

export const EXPORT_FORMATS = ['csv', 'xlsx', 'pdf'];
const CODE_SET = new Set(CODES);

export function normalizeFormat(f) {
  const x = String(f ?? 'csv').toLowerCase();
  if (!EXPORT_FORMATS.includes(x)) throw bad('Export format must be csv, xlsx or pdf');
  return x;
}

const asBool = (v) => v === '1' || v === 1 || v === true;

/** Header/footer customization shared by all formats. */
export function exportOptions(query = {}) {
  const str = (v) => String(v ?? '').trim().slice(0, 300);
  return {
    line1: str(query.line1),
    line2: str(query.line2),
    footer: str(query.footer),
    showDate: asBool(query.showDate),
    pageNumbers: asBool(query.pageNumbers),
  };
}

const displayLine2 = (opts, today) => [opts.line2, opts.showDate ? today : ''].filter(Boolean).join(' · ');
const cellVal = (c) => (c == null ? '' : typeof c === 'object' ? (c.v ?? '') : c);
const cellFill = (c) => (c && typeof c === 'object' && c.fill ? String(c.fill).replace(/^#/, '').replace(/^FF/i, '') : null);
const extOf = (format) => ({ csv: 'csv', xlsx: 'xlsx', pdf: 'pdf' })[format];
const typeOf = (format) =>
  format === 'xlsx'
    ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    : 'application/pdf';

// ---------- CSV ----------
const csvEsc = (v) => {
  const s = v == null ? '' : String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export function buildCsv({ columns, rows, opts, today }) {
  const lines = [];
  if (opts.line1) lines.push(csvEsc(opts.line1));
  const l2 = displayLine2(opts, today);
  if (l2) lines.push(csvEsc(l2));
  if (lines.length) lines.push('');
  lines.push(columns.map((c) => csvEsc(c.label)).join(','));
  for (const r of rows) lines.push(columns.map((c, i) => csvEsc(cellVal(r[i]))).join(','));
  if (opts.footer) {
    lines.push('');
    lines.push(csvEsc(opts.footer));
  }
  return '﻿' + lines.join('\r\n') + '\r\n';
}

// ---------- shared sizing ----------
function autoWidth(columns, rows) {
  return columns.map((c, i) => {
    if (c.width) return c.width;
    let w = String(c.label ?? '').length;
    const limit = Math.min(rows.length, 300);
    for (let r = 0; r < limit; r++) w = Math.max(w, String(cellVal(rows[r][i]) ?? '').length);
    return Math.min(48, Math.max(9, w + 2));
  });
}

// ---------- Excel ----------
const argb = (hex) => 'FF' + String(hex).replace(/^#/, '').toUpperCase().slice(-6);
const thin = () => ({ style: 'thin', color: { argb: 'FF000000' } });
const allBorders = () => ({ top: thin(), left: thin(), bottom: thin(), right: thin() });

export async function buildXlsx({ columns, rows, opts, today, title = 'Export', rtl = false, noFilter = false }) {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet(String(title).slice(0, 31) || 'Export');
  const n = columns.length;
  autoWidth(columns, rows).forEach((w, i) => { ws.getColumn(i + 1).width = w; });

  let rowNo = 1;
  const band = (text, size, bold) => {
    ws.mergeCells(rowNo, 1, rowNo, n);
    const cell = ws.getCell(rowNo, 1);
    cell.value = text;
    cell.font = { bold, size };
    cell.alignment = { horizontal: 'center', vertical: 'middle' };
    ws.getRow(rowNo).height = size >= 14 ? 24 : 19;
    rowNo++;
  };
  if (opts.line1) band(opts.line1, 14, true);
  const l2 = displayLine2(opts, today);
  if (l2) band(l2, 11, true);
  const firstRow = 1;
  const headerRowNo = rowNo;

  const header = ws.getRow(headerRowNo);
  columns.forEach((c, i) => {
    const cell = header.getCell(i + 1);
    cell.value = c.label;
    cell.font = { bold: true, size: c.rotateHeader ? 9 : 10 };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: argb(c.headerFill ?? 'EDEDED') } };
    cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true, textRotation: c.rotateHeader ? 90 : 0 };
    cell.border = allBorders();
  });
  header.height = columns.some((c) => c.rotateHeader) ? 56 : 32;

  rows.forEach((r, ri) => {
    const row = ws.getRow(++rowNo);
    columns.forEach((c, i) => {
      const raw = r[i];
      const cell = row.getCell(i + 1);
      const v = cellVal(raw);
      cell.value = v === '' ? null : v;
      const fill = cellFill(raw) ?? (ri % 2 === 1 ? 'F2F2F2' : null);
      if (fill) cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: argb(fill) } };
      cell.alignment = { horizontal: raw && typeof raw === 'object' && raw.align ? raw.align : 'left', vertical: 'middle' };
      cell.border = allBorders();
      cell.font = { size: 10 };
    });
  });

  if (opts.footer) {
    rowNo += 2;
    ws.mergeCells(rowNo, 1, rowNo, n);
    const cell = ws.getCell(rowNo, 1);
    cell.value = opts.footer;
    cell.font = { italic: true, size: 9 };
    cell.alignment = { horizontal: 'left', vertical: 'middle' };
  }

  try {
    ws.views = [{ state: 'frozen', ySplit: headerRowNo, topLeftCell: `A${headerRowNo + 1}`, rightToLeft: !!rtl }];
  } catch { /* freeze is a convenience only */ }
  if (!noFilter && n > 0) {
    try { ws.autoFilter = { from: { row: headerRowNo, column: 1 }, to: { row: headerRowNo, column: n } }; } catch { /* noop */ }
  }
  try { ws.printTitlesRow = `${firstRow}:${headerRowNo}`; } catch { /* noop */ }
  ws.pageSetup = {
    orientation: n > 6 ? 'landscape' : 'portrait',
    paperSize: 9, // A4
    fitToPage: true,
    fitToWidth: 1,
    fitToHeight: 0,
  };
  ws.pageMargins = { left: 0.25, right: 0.25, top: 0.4, bottom: 0.4, header: 0.2, footer: 0.2 };
  try {
    ws.headerFooter = {
      oddFooter: {
        center: { text: opts.pageNumbers ? 'Page &P of &N' : '', size: 9 },
        right: { text: opts.footer ? '' : '', size: 9 },
      },
    };
  } catch { /* print footer only */ }

  const buffer = await wb.xlsx.writeBuffer();
  return Buffer.from(buffer);
}

// ---------- PDF ----------
const FONT_CANDIDATES = [
  ['/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf', '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf'],
  ['C:/Windows/Fonts/arial.ttf', 'C:/Windows/Fonts/arialbd.ttf'],
  ['/System/Library/Fonts/Supplemental/Arial.ttf', '/System/Library/Fonts/Supplemental/Arial Bold.ttf'],
  ['/Library/Fonts/Arial.ttf', '/Library/Fonts/Arial Bold.ttf'],
];

function registerFonts(doc) {
  for (const [reg, bold] of FONT_CANDIDATES) {
    try {
      if (!fs.existsSync(reg)) continue;
      doc.registerFont('body', reg);
      const boldName = fs.existsSync(bold) ? 'body-bold' : 'body';
      if (boldName !== 'body') doc.registerFont(boldName, bold);
      return { regular: 'body', bold: boldName };
    } catch { /* try next */ }
  }
  return { regular: 'Helvetica', bold: 'Helvetica-Bold' };
}

export function buildPdf({ columns, rows, opts, today, title = 'Export', rtl = false }) {
  return new Promise((resolve, reject) => {
    const landscape = columns.length > 6;
    const doc = new PDFDocument({
      size: 'A4',
      layout: landscape ? 'landscape' : 'portrait',
      margins: { top: 36, bottom: 48, left: 36, right: 36 },
      bufferPages: true,
      info: { Title: String(title) },
    });
    const chunks = [];
    doc.on('data', (d) => chunks.push(d));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const fonts = registerFonts(doc);
    const margin = 36;
    const availW = doc.page.width - margin * 2;
    const weights = autoWidth(columns, rows);
    const totalW = weights.reduce((a, b) => a + b, 0) || 1;
    const widths = weights.map((w) => (availW * w) / totalW);
    const reversed = rtl ? [...columns.keys()].reverse() : columns.map((_, i) => i);
    const visualWidths = reversed.map((i) => widths[i]);
    const xAtVisual = (pos) => margin + visualWidths.slice(0, pos).reduce((a, b) => a + b, 0);

    const rotated = columns.some((c) => c.rotateHeader);
    let headerH = 30;
    if (rotated) {
      doc.font(fonts.bold).fontSize(8);
      const longest = columns.filter((c) => c.rotateHeader).reduce((m, c) => Math.max(m, doc.widthOfString(c.label)), 0);
      headerH = Math.min(150, longest + 16);
    }
    const bottomLimit = doc.page.height - 52;

    let y = margin;
    const l2 = displayLine2(opts, today);
    if (opts.line1) { doc.font(fonts.bold).fontSize(14).text(opts.line1, margin, y, { width: availW, align: 'center' }); y = doc.y + 3; }
    if (l2) { doc.font(fonts.bold).fontSize(11).text(l2, margin, y, { width: availW, align: 'center' }); y = doc.y + 7; }

    const drawHeader = (yy) => {
      doc.save();
      doc.rect(margin, yy, availW, headerH).fill('#EDEDED');
      doc.fillColor('#000000');
      reversed.forEach((ci, pos) => {
        const c = columns[ci];
        const x = xAtVisual(pos);
        const w = visualWidths[pos];
        doc.rect(x, yy, w, headerH).lineWidth(0.6).stroke('#808080');
        if (c.rotateHeader) {
          doc.font(fonts.bold).fontSize(8);
          const tw = doc.widthOfString(c.label);
          doc.save();
          doc.translate(x + w / 2, yy + headerH / 2);
          doc.rotate(-90);
          doc.text(c.label, -tw / 2, -3.5, { width: tw });
          doc.restore();
        } else {
          let size = 9;
          for (const s of [9, 8, 7.5, 7, 6.5]) {
            doc.font(fonts.bold).fontSize(s);
            if (doc.widthOfString(c.label) <= w - 4) { size = s; break; }
            size = s;
          }
          doc.font(fonts.bold).fontSize(size).text(c.label, x + 2, yy + Math.max(4, (headerH - 11) / 2), { width: w - 4, align: 'center', lineBreak: false });
        }
      });
      doc.restore();
      return yy + headerH;
    };

    y = drawHeader(y);
    doc.font(fonts.regular).fontSize(8.5);

    for (const r of rows) {
      const heights = columns.map((c, i) => {
        const v = String(cellVal(r[i]) ?? '');
        if (!v) return 13;
        doc.font(fonts.regular).fontSize(8.5);
        return Math.max(13, doc.heightOfString(v, { width: Math.max(10, widths[i] - 6) }) + 4);
      });
      const rowH = Math.max(...heights, 13);
      if (y + rowH > bottomLimit) {
        doc.addPage();
        y = drawHeader(margin);
        doc.font(fonts.regular).fontSize(8.5);
      }
      reversed.forEach((ci, pos) => {
        const raw = r[ci];
        const x = xAtVisual(pos);
        const w = visualWidths[pos];
        const fill = cellFill(raw);
        if (fill) { doc.save(); doc.rect(x, y, w, rowH).fill('#' + fill); doc.restore(); }
        doc.rect(x, y, w, rowH).lineWidth(0.4).stroke('#A6A6A6');
        const v = String(cellVal(raw) ?? '');
        if (v) {
          const align = raw && typeof raw === 'object' && raw.align === 'center' ? 'center' : 'left';
          doc.font(fonts.regular).fontSize(8.5).text(v, x + 3, y + 2, { width: w - 6, height: rowH - 3, align });
        }
      });
      y += rowH;
    }

    if (opts.footer || opts.pageNumbers) {
      const range = doc.bufferedPageRange();
      for (let i = range.start; i < range.start + range.count; i++) {
        doc.switchToPage(i);
        const fy = doc.page.height - 36;
        const prevBottom = doc.page.margins.bottom;
        doc.page.margins.bottom = 20; // allow footer text below the normal bottom margin
        doc.save();
        doc.moveTo(margin, fy - 8).lineTo(doc.page.width - margin, fy - 8).lineWidth(0.6).stroke('#808080');
        if (opts.footer) doc.font(fonts.regular).fontSize(8).text(opts.footer, margin, fy, { width: availW * 0.7, align: 'left', lineBreak: false });
        if (opts.pageNumbers) doc.font(fonts.regular).fontSize(8).text(`Page ${i - range.start + 1} of ${range.count}`, margin, fy, { width: availW, align: 'right', lineBreak: false });
        doc.restore();
        doc.page.margins.bottom = prevBottom;
      }
    }
    doc.end();
  });
}

// ---------- dispatcher ----------
export async function buildExport(format, table) {
  if (format === 'csv') return { body: buildCsv(table), contentType: 'text/csv; charset=utf-8', ext: extOf(format) };
  if (format === 'xlsx') return { body: await buildXlsx(table), contentType: typeOf(format), ext: extOf(format) };
  return { body: await buildPdf(table), contentType: typeOf(format), ext: extOf(format) };
}

// ---------- monthly attendance register (S.pdf layout) ----------
export const MONTHLY_COUNT_DEFS = [
  { code: 'P', label: 'Attendance (P)' },
  { code: 'L', label: 'Late Arrival (L)' },
  { code: 'A', label: 'Absence (A)' },
  { code: 'FP', label: 'Full-Day Permission (FP)' },
  { code: 'HA', label: 'Half-Day Absence (HA)' },
  { code: 'HP', label: 'Half-Day Permission (HP)' },
  { code: 'LV', label: 'Leave (LV)' },
  { code: 'S', label: 'Sick (S)' },
  { code: 'TA', label: 'Official Tasks Assignment (TA)' },
  { code: 'TC', label: 'Training Courses (TC)' },
];

const FILL_PEACH = 'F8CBAD';
const FILL_BLUE = 'DDEBF7';

/**
 * Builds the register grid from a monthlySheet result.
 * empInfo: Map employeeId -> { name, surname, location }.
 */
export function monthlyTable(sheet, empInfo) {
  const columns = [
    { label: 'No.', width: 5 },
    { label: 'Location', width: 15 },
    { label: 'Name', width: 17 },
    { label: 'Surname', width: 17 },
    ...Array.from({ length: 31 }, (_, i) => ({ label: String(i + 1), width: 4.4 })),
    ...MONTHLY_COUNT_DEFS.map((d) => ({ label: d.label, width: 4.4, rotateHeader: true })),
  ];
  const rows = sheet.rows.map((r, idx) => {
    const info = empInfo.get(r.id) ?? {};
    const counts = {};
    for (const c of r.cells) if (CODE_SET.has(c.code)) counts[c.code] = (counts[c.code] ?? 0) + 1;
    return [
      { v: idx + 1, fill: FILL_BLUE, align: 'center' },
      { v: info.location ?? '', fill: FILL_PEACH },
      { v: info.name ?? r.name, fill: FILL_PEACH },
      { v: info.surname ?? '', fill: FILL_PEACH },
      ...Array.from({ length: 31 }, (_, i) => {
        const code = r.cells[i]?.code ?? '';
        return { v: CODE_SET.has(code) ? code : code === 'WO' ? '/' : '', fill: FILL_PEACH, align: 'center' };
      }),
      ...MONTHLY_COUNT_DEFS.map((d) => ({ v: counts[d.code] ?? 0, fill: FILL_BLUE, align: 'center' })),
    ];
  });
  return { columns, rows };
}
