import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import ExcelJS from 'exceljs';
import { inflateSync } from 'node:zlib';
import { monthlyTable, MONTHLY_COUNT_DEFS } from '../src/services/export.js';
import { createServer } from '../src/server.js';

const loadXlsx = async (buf) => {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(Buffer.from(buf));
  return wb.worksheets[0];
};
const rowValues = (ws, r) => ws.getRow(r).values.slice(1).map((v) => (v && typeof v === 'object' ? (v.text ?? v.richText?.map((x) => x.text).join('') ?? '') : (v ?? '')));
function findHeaderRow(ws, firstCell) {
  for (let r = 1; r <= 6; r++) {
    if (rowValues(ws, r)[0] === firstCell) return r;
  }
  return 0;
}

describe('exports: formats and customizable header/footer', () => {
  test('monthlyTable follows the register layout (No/Location/Designation/Name/Surname, 31 days, 10 count columns)', () => {
    const cells = Array.from({ length: 31 }, () => ({ code: '' }));
    cells[0] = { code: 'P' };
    cells[1] = { code: 'WO' };
    cells[2] = { code: 'A' };
    cells[3] = { code: 'LV' };
    const sheet = { rows: [{ id: 7, employee_number: 'E7', name: 'Full Name', cells }] };
    const empInfo = new Map([[7, { name: 'Full', surname: 'Name', location: 'Head Office', designation: 'Engineer' }]]);
    const { columns, rows } = monthlyTable(sheet, empInfo, 'en');
    assert.equal(columns.length, 5 + 31 + 10);
    assert.deepEqual(columns.slice(0, 5).map((c) => c.label), ['No.', 'Location', 'Designation', 'Name', 'Surname']);
    assert.equal(columns[5].label, '1');
    assert.equal(columns[35].label, '31');
    assert.deepEqual(columns.slice(36).map((c) => c.label), MONTHLY_COUNT_DEFS.map((d) => d.label));
    const [row] = rows;
    assert.equal(row[0].v, 1);
    assert.equal(row[1].v, 'Head Office');
    assert.equal(row[2].v, 'Engineer', 'cargo (designation) has its own column, before the name');
    assert.equal(row[3].v, 'Full');
    assert.equal(row[4].v, 'Name');
    assert.equal(row[5].v, 'P');
    assert.equal(row[6].v, '/', 'weekly offs are marked / in the register');
    assert.equal(row[7].v, 'A');
    // counts: P=1 at 36, L=0 at 37, A=1 at 38, HP=0 at 41, LV=1 at 42, others 0
    assert.equal(row[36].v, 1);
    assert.equal(row[37].v, 0);
    assert.equal(row[38].v, 1);
    assert.equal(row[41].v, 0);
    assert.equal(row[42].v, 1);
    assert.equal(row[45].v, 0);
  });

  test('HTTP: CSV, Excel and PDF exports honour header/footer customization', async () => {
    const { server, attendanceToken } = createServer({ dbFile: ':memory:' });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${server.address().port}`;
    const getBuf = async (path) => {
      const res = await fetch(base + path);
      return { status: res.status, buf: Buffer.from(await res.arrayBuffer()), type: res.headers.get('content-type') };
    };
    try {
      const created = await fetch(base + '/api/departments', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Attendance-Token': attendanceToken }, body: JSON.stringify({ nameEn: 'Ops' }) });
      const dept = await created.json();
      await fetch(base + '/api/employees', {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Attendance-Token': attendanceToken },
        body: JSON.stringify({ firstName: 'Ada', lastName: 'Lovelace', departmentId: dept.id, joiningDate: '2025-01-01' }),
      });

      const hdr = 'line1=Acme%20Corp&line2=Staff%20List&footer=Confidential&showDate=1&pageNumbers=1';

      const csv = await getBuf(`/api/export/employees?format=csv&lang=en&${hdr}`);
      assert.equal(csv.status, 200);
      assert.deepEqual([...csv.buf.slice(0, 3)], [0xef, 0xbb, 0xbf], 'CSV keeps the UTF-8 BOM');
      const csvText = csv.buf.toString('utf8');
      assert.match(csvText, /^﻿Acme Corp\r\nStaff List · \d{4}-\d{2}-\d{2}/);
      assert.match(csvText, /Employee ID,Designation,Name/, 'cargo column comes before the name');
      assert.match(csvText, /Confidential\r\n$/);

      const xlsx = await getBuf(`/api/export/employees?format=xlsx&lang=en&${hdr}`);
      assert.equal(xlsx.status, 200);
      assert.match(xlsx.type, /spreadsheetml/);
      assert.equal(xlsx.buf.slice(0, 2).toString(), 'PK');
      const ws = await loadXlsx(xlsx.buf);
      assert.equal(rowValues(ws, 1)[0], 'Acme Corp');
      assert.match(String(rowValues(ws, 2)[0]), /^Staff List · /);
      const headerRow = findHeaderRow(ws, 'Employee ID');
      assert.ok(headerRow > 2, 'header row follows the title band');
      const dataRow = rowValues(ws, headerRow + 1);
      assert.ok(!dataRow[1], 'the Designation column precedes the name and is empty in this fixture');
      assert.ok(dataRow[2].includes('Ada') && dataRow[2].includes('Lovelace'), 'employee name lands in the Name column');

      const pdf = await getBuf(`/api/export/employees?format=pdf&lang=en&${hdr}`);
      assert.equal(pdf.status, 200);
      assert.match(pdf.type, /pdf/);
      assert.equal(pdf.buf.slice(0, 4).toString(), '%PDF');
      assert.ok(pdf.buf.length > 2000);
      // Decompress content streams, decode text via each font's ToUnicode CMap
      // (embedded TTFs show glyph codes, not literal strings), and verify footer/page numbers.
      const raw = pdf.buf.toString('latin1');
      const streams = [];
      for (const m of raw.matchAll(/stream\r?\n([\s\S]*?)endstream/g)) {
        try { streams.push(inflateSync(Buffer.from(m[1], 'latin1')).toString('latin1')); } catch { streams.push(m[1]); }
      }
      const units2str = (hex) => { let out = ''; const h = hex.replace(/\s/g, ''); for (let i = 0; i + 4 <= h.length; i += 4) out += String.fromCharCode(parseInt(h.slice(i, i + 4), 16)); return out; };
      const buildCmap = (text) => {
        const map = new Map();
        for (const rawLine of text.split('\n')) {
          const line = rawLine.trim();
          let mm = line.match(/^<([0-9a-fA-F]{4})>\s*<([0-9a-fA-F]{4})>\s*\[([^\]]*)\]\s*$/);
          if (mm) {
            const lo = parseInt(mm[1], 16);
            [...mm[3].matchAll(/<([0-9a-fA-F\s]+)>/g)].forEach((x, k) => map.set(lo + k, units2str(x[1])));
            continue;
          }
          mm = line.match(/^<([0-9a-fA-F]{4})>\s*<([0-9a-fA-F]{4})>\s*<([0-9a-fA-F]{4,8})>\s*$/);
          if (mm) {
            const lo = parseInt(mm[1], 16); const hi = parseInt(mm[2], 16); const base = parseInt(mm[3], 16);
            for (let c = lo; c <= hi; c++) map.set(c, String.fromCodePoint(base + c - lo));
          }
        }
        return map;
      };
      const content = streams.filter((x) => x.includes(' TJ') || x.includes(' Tj')).join('\n');
      let haystack = streams.join('\n'); // also covers literal-string (standard font) output
      for (const cs of streams.filter((x) => x.includes('beginbfrange') || x.includes('beginbfchar'))) {
        const map = buildCmap(cs);
        if (!map.size) continue;
        for (const hm of content.matchAll(/<([0-9a-fA-F]{4,})>/g)) {
          const hex = hm[1];
          for (let i = 0; i + 4 <= hex.length; i += 4) haystack += map.get(parseInt(hex.slice(i, i + 4), 16)) || '';
        }
      }
      assert.ok(haystack.includes('Confidential'), 'PDF footer text is drawn');
      assert.ok(haystack.includes('Page 1 of 1'), 'PDF page numbers are drawn');

      const bad = await getBuf('/api/export/employees?format=docx');
      assert.equal(bad.status, 400);
    } finally {
      server.close();
    }
  });

  test('HTTP: generic table export (visible/selected rows) to Excel with footer', async () => {
    const { server, attendanceToken } = createServer({ dbFile: ':memory:' });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${server.address().port}`;
    try {
      const res = await fetch(base + '/api/export/table', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Attendance-Token': attendanceToken },
        body: JSON.stringify({
          format: 'xlsx', line1: 'My Header', line2: 'My Table', footer: 'My Footer',
          columns: ['Code', 'Meaning'], rows: [['P', 'Present'], ['A', 'Absent']],
        }),
      });
      assert.equal(res.status, 200);
      const ws = await loadXlsx(Buffer.from(await res.arrayBuffer()));
      assert.equal(rowValues(ws, 1)[0], 'My Header');
      const headerRow = findHeaderRow(ws, 'Code');
      assert.ok(headerRow > 0);
      assert.deepEqual(rowValues(ws, headerRow + 1).slice(0, 2), ['P', 'Present']);
      let footerFound = false;
      ws.eachRow((row) => { if (rowValues(ws, row.number).includes('My Footer')) footerFound = true; });
      assert.ok(footerFound, 'custom footer text is written below the table');

      const refused = await fetch(base + '/api/export/table', {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Attendance-Token': attendanceToken },
        body: JSON.stringify({ format: 'xlsx', columns: [], rows: [] }),
      });
      assert.equal(refused.status, 400);
    } finally {
      server.close();
    }
  });

  test('HTTP: monthly attendance export follows the S.pdf register layout', async () => {
    const srv = createServer({ dbFile: ':memory:' });
    const attendanceToken = srv.attendanceToken;
    await new Promise((r) => srv.server.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${srv.server.address().port}`;
    try {
      const post = async (path, body) => {
        const res = await fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Attendance-Token': attendanceToken }, body: JSON.stringify(body) });
        return { status: res.status, json: await res.json() };
      };
      const dept = (await post('/api/departments', { nameEn: 'Ops' })).json;
      const branch = (await post('/api/branches', { nameEn: 'Head Office' })).json;
      const emp = (await post('/api/employees', { firstName: 'Eve', lastName: 'Employee', departmentId: dept.id, branchId: branch.id, joiningDate: '2025-01-01' })).json;
      const meta = await (await fetch(base + '/api/meta')).json();
      const today = meta.today;
      const markRes = await fetch(base + '/api/attendance', {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Attendance-Token': attendanceToken },
        body: JSON.stringify({ employeeId: emp.id, date: today, status: 'P', confirm: true }),
      });
      assert.equal(markRes.status, 200);

      const month = today.slice(0, 7);
      const dayNum = Number(today.slice(8, 10));
      const res = await fetch(`${base}/api/export/monthly?format=xlsx&month=${month}&lang=en&line1=Acme&line2=Monthly%20Attendance`);
      assert.equal(res.status, 200);
      const ws = await loadXlsx(Buffer.from(await res.arrayBuffer()));
      const headerRow = findHeaderRow(ws, 'No.');
      assert.equal(headerRow, 3, 'title band (2 rows) then the register header');
      const headers = rowValues(ws, headerRow);
      assert.equal(headers.length, 46);
      assert.deepEqual(headers.slice(0, 5), ['No.', 'Location', 'Designation', 'Name', 'Surname']);
      assert.equal(headers[5], '1');
      assert.equal(headers[35], '31');
      assert.equal(headers[36], 'Attendance (P)');
      assert.equal(headers[45], 'Training Courses (TC)');
      const eveRow = rowValues(ws, headerRow + 1);
      assert.equal(eveRow[1], 'Head Office');
      assert.equal(eveRow[2] ?? '', '', 'no designation assigned in this fixture');
      assert.equal(eveRow[3], 'Eve');
      assert.equal(eveRow[4], 'Employee');
      assert.equal(eveRow[5 + dayNum - 1], 'P', 'today\'s code lands on its day column');
      assert.equal(eveRow[36], 1, 'Attendance (P) count column totals the month');

      const pdfRes = await fetch(`${base}/api/export/monthly?format=pdf&month=${month}&lang=en&line1=Acme&line2=Monthly%20Attendance&pageNumbers=1`);
      assert.equal(pdfRes.status, 200);
      const pdfBuf = Buffer.from(await pdfRes.arrayBuffer());
      assert.equal(pdfBuf.slice(0, 4).toString(), '%PDF');

      // Column names are Arabic by default; English only when explicitly requested.
      const csvAr = await (await fetch(`${base}/api/export/monthly?format=csv&month=${month}`)).text();
      assert.ok(csvAr.includes('الرقم الوظيفي,المسمى الوظيفي,الاسم,'), 'monthly CSV headers are Arabic by default, cargo before name');
      const empAr = await (await fetch(`${base}/api/export/employees?format=csv`)).text();
      assert.ok(empAr.includes('الرقم الوظيفي,المسمى الوظيفي,الاسم,'), 'employees CSV headers are Arabic by default');

    } finally {
      srv.server.close();
    }
  });
});
