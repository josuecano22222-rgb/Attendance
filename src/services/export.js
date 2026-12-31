// Export builders: CSV (with customizable header/footer lines), Excel (.xlsx) and PDF.
// Monthly attendance uses the classic register layout: title band, No. | Title |
// Name | Surname | days 1-31 | per-code count columns (P, L, A, FP, HA, HP, LV, S, TA, TC).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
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
    // Column names in Arabic unless English is explicitly requested.
    lang: str(query.lang) === 'en' ? 'en' : 'ar',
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
  let s = v == null ? '' : String(v);
  // Formula-injection guard: text cells starting with = + - @ (or tab/CR) get an
  // apostrophe prefix so spreadsheet apps open them as text. Real numbers pass through.
  if (typeof v === 'string' && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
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
const FONT_DIR = path.dirname(fileURLToPath(import.meta.url));
const FONT_CANDIDATES = [
  [path.join(FONT_DIR, '../../assets/fonts/DejaVuSans.ttf'), path.join(FONT_DIR, '../../assets/fonts/DejaVuSans-Bold.ttf')],
  ['/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf', '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf'],
  ['/usr/share/fonts/truetype/noto/NotoSansArabic-Regular.ttf', '/usr/share/fonts/truetype/noto/NotoSansArabic-Bold.ttf'],
  ['/usr/share/fonts/truetype/noto/NotoNaskhArabic-Regular.ttf', '/usr/share/fonts/truetype/noto/NotoNaskhArabic-Bold.ttf'],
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

// Arabic shaping table (generated from Unicode data): codepoint -> [joining class, iso, final, initial, medial]
const AR_FORMS = {
  0x0621: ['N',0xfe80,0,0,0],
  0x0622: ['R',0xfe81,0xfe82,0,0],
  0x0623: ['R',0xfe83,0xfe84,0,0],
  0x0624: ['R',0xfe85,0xfe86,0,0],
  0x0625: ['R',0xfe87,0xfe88,0,0],
  0x0626: ['D',0xfe89,0xfe8a,0xfe8b,0xfe8c],
  0x0627: ['R',0xfe8d,0xfe8e,0,0],
  0x0628: ['D',0xfe8f,0xfe90,0xfe91,0xfe92],
  0x0629: ['D',0xfe93,0xfe94,0,0],
  0x062A: ['D',0xfe95,0xfe96,0xfe97,0xfe98],
  0x062B: ['D',0xfe99,0xfe9a,0xfe9b,0xfe9c],
  0x062C: ['D',0xfe9d,0xfe9e,0xfe9f,0xfea0],
  0x062D: ['D',0xfea1,0xfea2,0xfea3,0xfea4],
  0x062E: ['D',0xfea5,0xfea6,0xfea7,0xfea8],
  0x062F: ['R',0xfea9,0xfeaa,0,0],
  0x0630: ['R',0xfeab,0xfeac,0,0],
  0x0631: ['R',0xfead,0xfeae,0,0],
  0x0632: ['R',0xfeaf,0xfeb0,0,0],
  0x0633: ['D',0xfeb1,0xfeb2,0xfeb3,0xfeb4],
  0x0634: ['D',0xfeb5,0xfeb6,0xfeb7,0xfeb8],
  0x0635: ['D',0xfeb9,0xfeba,0xfebb,0xfebc],
  0x0636: ['D',0xfebd,0xfebe,0xfebf,0xfec0],
  0x0637: ['D',0xfec1,0xfec2,0xfec3,0xfec4],
  0x0638: ['D',0xfec5,0xfec6,0xfec7,0xfec8],
  0x0639: ['D',0xfec9,0xfeca,0xfecb,0xfecc],
  0x063A: ['D',0xfecd,0xfece,0xfecf,0xfed0],
  0x0641: ['D',0xfed1,0xfed2,0xfed3,0xfed4],
  0x0642: ['D',0xfed5,0xfed6,0xfed7,0xfed8],
  0x0643: ['D',0xfed9,0xfeda,0xfedb,0xfedc],
  0x0644: ['D',0xfedd,0xfede,0xfedf,0xfee0],
  0x0645: ['D',0xfee1,0xfee2,0xfee3,0xfee4],
  0x0646: ['D',0xfee5,0xfee6,0xfee7,0xfee8],
  0x0647: ['D',0xfee9,0xfeea,0xfeeb,0xfeec],
  0x0648: ['R',0xfeed,0xfeee,0,0],
  0x0649: ['D',0xfeef,0xfef0,0,0],
  0x064A: ['D',0xfef1,0xfef2,0xfef3,0xfef4],
  0x0671: ['R',0xfb50,0xfb51,0,0],
};
// Lam-alef ligatures: [isolated, final] keyed by the alef codepoint
const LAM_ALEF = { 0x0622: [0xFEF5,0xFEF6], 0x0623: [0xFEF7,0xFEF8], 0x0625: [0xFEF9,0xFEFA], 0x0627: [0xFEFB,0xFEFC] };

const AR_DIACRITIC = (cp) => (cp >= 0x064B && cp <= 0x0652) || cp === 0x0670;

function shapeArabicRun(tokens) {
  const glyphs = tokens.map((tok, i) => {
    const prev = tokens[i - 1];
    const next = tokens[i + 1];
    const prevJoins = !!prev && prev.cls === 'D' && tok.cls !== 'N';
    if (tok.lig) return String.fromCodePoint(tok.lig[prevJoins ? 1 : 0]) + (tok.dia || '');
    const nextJoins = tok.cls === 'D' && !!next && next.cls !== 'N';
    const idx = prevJoins ? (nextJoins ? 3 : 1) : (nextJoins ? 2 : 0);
    const cp = tok.forms[idx] || tok.forms[1] || tok.forms[0];
    return String.fromCodePoint(cp) + (tok.dia || '');
  });
  return glyphs.reverse().join('');
}

/**
 * Splits a string into reading-order (visual) runs for a renderer that draws
 * left-to-right without bidi support (PDFKit/fontkit lays Arabic out in logical
 * order, which mirrors it — audit A-04). Arabic runs come back shaped with
 * presentation forms in visual order; Latin/digit runs keep their internal LTR
 * order, so "2027" is never reversed into "7202". If the first strong character
 * is Arabic, the paragraph is RTL and the run order is reversed.
 */
export function visualRuns(str) {
  const s = String(str ?? '');
  if (!/[\u0600-\u06FF\uFB50-\uFEFF]/.test(s)) return s ? [{ text: s, ar: false }] : [];
  const runs = [];
  let cur = null;
  const pushAr = (tok) => { if (!cur || !cur.ar) { cur = { ar: true, tokens: [] }; runs.push(cur); } cur.tokens.push(tok); };
  const pushOther = (ch) => { if (!cur || cur.ar) { cur = { ar: false, text: '' }; runs.push(cur); } cur.text += ch; };
  const chars = [...s];
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i];
    const cp = ch.codePointAt(0);
    if (cp === 0x0640) { pushAr({ cls: 'D', forms: [0x0640, 0x0640, 0x0640, 0x0640] }); continue; }
    if (AR_DIACRITIC(cp)) {
      if (cur && cur.ar && cur.tokens.length) { const t = cur.tokens[cur.tokens.length - 1]; t.dia = (t.dia || '') + ch; }
      else pushOther(ch);
      continue;
    }
    const info = AR_FORMS[cp];
    if (info) {
      const lig = cp === 0x0644 && i + 1 < chars.length ? LAM_ALEF[chars[i + 1].codePointAt(0)] : null;
      if (lig) { pushAr({ cls: 'R', lig }); i++; }
      else pushAr({ cls: info[0], forms: [info[1], info[2], info[3], info[4]] });
      continue;
    }
    pushOther(ch);
  }
  const parts = runs.map((r) => (r.ar ? { text: shapeArabicRun(r.tokens), ar: true } : { text: r.text, ar: false }));
  const firstStrong = runs.find((r) => r.ar || r.text.trim());
  if (firstStrong && firstStrong.ar) parts.reverse();
  return parts;
}

/** Shapes Arabic text into visual order with presentation forms, for renderers without text shaping (pdfkit). */
export function shapeArabic(str) {
  return visualRuns(str).map((r) => r.text).join('');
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
    // A-04: fontkit shapes Arabic into *logical* order and PDFKit draws it
    // left-to-right, which mirrors Arabic text and reverses digit runs inside
    // mixed strings ("2026" printed as "6202"). So runs are ordered here
    // (visualRuns) and drawn at absolute positions: Arabic runs (already shaped
    // presentation forms, visual order) are drawn character-by-character so the
    // font engine cannot re-shape or re-order them; Latin/digit runs draw as
    // ordinary strings, keeping their internal LTR order.
    const mWidth = (str) => doc.widthOfString(shapeArabic(str));
    const drawRun = (run, x, y) => {
      if (!run.text) return 0;
      if (run.ar) {
        let cx = x;
        for (const ch of run.text) {
          doc.text(ch, cx, y, { lineBreak: false });
          cx += doc.widthOfString(ch);
        }
        return cx - x;
      }
      doc.text(run.text, x, y, { lineBreak: false });
      return doc.widthOfString(run.text);
    };
    const drawLine = (str, x, y, width, align = 'left') => {
      const runs = visualRuns(str);
      const total = runs.reduce((sum, r) => sum + doc.widthOfString(r.text), 0);
      let cx = align === 'center' ? x + Math.max(0, (width - total) / 2)
        : align === 'right' ? x + Math.max(0, width - total) : x;
      for (const run of runs) cx += drawRun(run, cx, y);
      return total;
    };
    const wrapLines = (str, width) => {
      const lines = [];
      for (const para of String(str).split('\n')) {
        const words = para.split(/\s+/).filter(Boolean);
        if (!words.length) { lines.push(''); continue; }
        let line = '';
        const pushWord = (word) => {
          let rest = word;
          while (mWidth(rest) > width && rest.length > 1) {
            let cut = 1;
            while (cut < rest.length && mWidth(rest.slice(0, cut + 1)) <= width) cut++;
            lines.push(rest.slice(0, cut));
            rest = rest.slice(cut);
          }
          line = rest;
        };
        for (const word of words) {
          if (!line) { pushWord(word); continue; }
          const cand = `${line} ${word}`;
          if (mWidth(cand) <= width) line = cand;
          else { lines.push(line); line = ''; pushWord(word); }
        }
        if (line) lines.push(line);
      }
      return lines.length ? lines : [''];
    };
    const drawWrapped = (str, x, y, width, align, lineHeight) => {
      wrapLines(str, width).forEach((ln, i) => drawLine(ln, x, y + i * lineHeight, width, align));
    };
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
      const longest = columns.filter((c) => c.rotateHeader).reduce((m, c) => Math.max(m, mWidth(c.label)), 0);
      headerH = Math.min(150, longest + 16);
    }
    const bottomLimit = doc.page.height - 52;

    let y = margin;
    const l2 = displayLine2(opts, today);
    if (opts.line1) { doc.font(fonts.bold).fontSize(14); drawLine(opts.line1, margin, y, availW, 'center'); y += 20; }
    if (l2) { doc.font(fonts.bold).fontSize(11); drawLine(l2, margin, y, availW, 'center'); y += 20; }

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
          const tw = mWidth(c.label);
          doc.save();
          doc.translate(x + w / 2, yy + headerH / 2);
          doc.rotate(-90);
          drawLine(c.label, -tw / 2, -3.5, tw, 'left');
          doc.restore();
        } else {
          let size = 9;
          for (const s of [9, 8, 7.5, 7, 6.5]) {
            doc.font(fonts.bold).fontSize(s);
            if (mWidth(c.label) <= w - 4) { size = s; break; }
            size = s;
          }
          doc.font(fonts.bold).fontSize(size); drawLine(c.label, x + 2, yy + Math.max(4, (headerH - 11) / 2), w - 4, 'center');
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
        return Math.max(13, wrapLines(v, Math.max(10, widths[i] - 6)).length * 10.5 + 3);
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
          doc.font(fonts.regular).fontSize(8.5); drawWrapped(v, x + 3, y + 2, w - 6, align, 10.5);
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
        if (opts.footer) { doc.font(fonts.regular).fontSize(8); drawLine(opts.footer, margin, fy, availW * 0.7, 'left'); }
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
  { code: 'P', label: 'Attendance (P)', labelAr: 'الحضور (P)' },
  { code: 'L', label: 'Late Arrival (L)', labelAr: 'التأخير (L)' },
  { code: 'A', label: 'Absence (A)', labelAr: 'الغياب (A)' },
  { code: 'FP', label: 'Full-Day Permission (FP)', labelAr: 'إذن يوم كامل (FP)' },
  { code: 'HA', label: 'Half-Day Absence (HA)', labelAr: 'غياب نصف يوم (HA)' },
  { code: 'HP', label: 'Half-Day Permission (HP)', labelAr: 'إذن نصف يوم (HP)' },
  { code: 'LV', label: 'Leave (LV)', labelAr: 'إجازة (LV)' },
  { code: 'S', label: 'Sick (S)', labelAr: 'إجازة مرضية (S)' },
  { code: 'TA', label: 'Official Tasks Assignment (TA)', labelAr: 'مأمورية عمل رسمية (TA)' },
  { code: 'TC', label: 'Training Courses (TC)', labelAr: 'دورات تدريبية (TC)' },
];

const FILL_PEACH = 'F8CBAD';
const FILL_BLUE = 'DDEBF7';

/**
 * Builds the register grid from a monthlySheet result.
 * empInfo: Map employeeId -> { title, name, surname }.
 */
export function monthlyTable(sheet, empInfo, lang = 'ar') {
  const ar = lang === 'ar';
  const columns = [
    { label: ar ? 'م' : 'No.', width: 5 },
    { label: ar ? 'اللقب' : 'Title', width: 15 },
    { label: ar ? 'الاسم' : 'Name', width: 17 },
    { label: ar ? 'العائلة' : 'Surname', width: 17 },
    ...Array.from({ length: 31 }, (_, i) => ({ label: String(i + 1), width: 4.4 })),
    ...MONTHLY_COUNT_DEFS.map((d) => ({ label: ar && d.labelAr ? d.labelAr : d.label, width: 4.4, rotateHeader: true })),
  ];
  const rows = sheet.rows.map((r, idx) => {
    const info = empInfo.get(r.id) ?? {};
    const counts = {};
    for (const c of r.cells) if (CODE_SET.has(c.code)) counts[c.code] = (counts[c.code] ?? 0) + 1;
    return [
      { v: idx + 1, fill: FILL_BLUE, align: 'center' },
      { v: info.title ?? r.title ?? '', fill: FILL_PEACH },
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
