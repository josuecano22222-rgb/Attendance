import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import ExcelJS from 'exceljs';
import { setup } from './helpers.js';
import {
  parseImportFile, suggestMapping, FIELDS,
  previewEmployees, commitEmployees, previewDepartments, commitDepartments, importTemplate,
} from '../src/services/import.js';
import { peopleService } from '../src/services/people.js';
import { createServer } from '../src/server.js';

const empPayload = (headers, rows, options = {}, mapping = null) => ({
  headers, rows, mapping: mapping ?? suggestMapping(headers, FIELDS.employees), options,
});
const deptPayload = (headers, rows, options = {}) => ({
  headers, rows, mapping: suggestMapping(headers, FIELDS.departments), options,
});

describe('import: file parsing', () => {
  test('CSV: BOM, quoted commas and dd/mm/yyyy values survive parsing', async () => {
    const csv = '\uFEFFEmployee ID,First name,Joining date\n"EMP-9","Ada, A.",05/01/2026\n';
    const parsed = await parseImportFile(Buffer.from(csv, 'utf8'), 'staff.csv');
    assert.deepEqual(parsed.headers, ['Employee ID', 'First name', 'Joining date']);
    assert.equal(parsed.rows[0][1], 'Ada, A.');
    assert.equal(parsed.rows[0][2], '05/01/2026');
  });

  test('CSV: semicolon-delimited files (common in Arabic Excel locales) parse too', async () => {
    const csv = 'Employee ID;First name\nEMP-1;Sara\n';
    const parsed = await parseImportFile(Buffer.from(csv, 'utf8'), 'staff.csv');
    assert.equal(parsed.headers[1], 'First name');
    assert.equal(parsed.rows[0][0], 'EMP-1');
  });

  test('XLSX: workbook rows and date cells come through as ISO strings', async () => {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Staff');
    ws.addRow(['Employee ID', 'First name', 'Joining date']);
    ws.addRow(['EMP-7', 'Sara', new Date(Date.UTC(2026, 0, 5))]);
    const buf = Buffer.from(await wb.xlsx.writeBuffer());
    const parsed = await parseImportFile(buf, 'staff.xlsx');
    assert.deepEqual(parsed.headers, ['Employee ID', 'First name', 'Joining date']);
    assert.equal(parsed.rows[0][2], '2026-01-05');
  });

  test('Arabic headers auto-map to the employee fields', () => {
    const headers = ['الرقم الوظيفي', 'اللقب', 'الاسم الأول', 'العائلة', 'الحالة الاجتماعية', 'القسم', 'تاريخ التعيين'];
    const m = suggestMapping(headers, FIELDS.employees);
    assert.equal(m.employeeNumber, 0);
    assert.equal(m.title, 1);
    assert.equal(m.firstName, 2);
    assert.equal(m.familyName, 3);
    assert.equal(m.maritalStatus, 4);
    assert.equal(m.department, 5);
    assert.equal(m.joiningDate, 6);
  });

  test('the template headers themselves auto-map cleanly', () => {
    const firstLine = (dataset) => importTemplate(dataset, '2027-03-10').body.split('\r\n')[0].split(',');
    const empM = suggestMapping(firstLine('employees'), FIELDS.employees);
    assert.equal(empM.employeeNumber, 0);
    assert.equal(empM.title, 1);
    assert.equal(empM.department, 9);
    assert.equal(empM.reportsTo, 10);
    const deptM = suggestMapping(firstLine('departments'), FIELDS.departments);
    assert.equal(deptM.nameEn, 0);
    assert.equal(deptM.head, 3);
  });

  test('templates carry friendly headers and are rejected for unknown datasets', () => {
    const t = importTemplate('employees', '2027-03-10');
    assert.equal(t.csv, true);
    assert.ok(t.body.includes('Employee ID') && t.body.includes('First name'));
    assert.throws(() => importTemplate('bogus', '2027-03-10'), /Unknown import dataset/);
  });
});

describe('import: employee preview', () => {
  const HEADERS = ['Employee ID', 'Title', 'First name', 'Last name', 'Marital status', 'Status', 'Department', 'Reports to', 'Joining date', 'Email'];

  test('valid rows are ready; missing names and bad dates are errors with reasons', () => {
    const c = setup();
    const mgrNumber = peopleService.get(c.db, c.mgr.id).employee_number;
    const rows = [
      ['EMP-1001', 'Dr', 'Sara', 'Ali', 'متزوج', 'Active', 'Operations', mgrNumber, '2026-01-05', 'sara@example.com'],
      ['EMP-1002', '', '', 'NoFirst', '', '', 'Operations', '', '2026-01-05', ''],
      ['EMP-1003', '', 'Bad', 'Date', '', '', 'Operations', '', 'not-a-date', ''],
      ['EMP-1004', '', 'Ghost', 'Dept', '', '', 'Sales', '', '2026-01-05', ''],
    ];
    const prev = previewEmployees(c.db, empPayload(HEADERS, rows));
    assert.equal(prev.rows[0].status, 'ready');
    assert.match(prev.rows[1].errors.join(' '), /First name is required/);
    assert.match(prev.rows[2].errors.join(' '), /Joining date/);
    assert.match(prev.rows[3].errors.join(' '), /Department "Sales" was not found/);
    assert.equal(prev.summary.ready, 1);
    assert.equal(prev.summary.error, 3);

    const withCreate = previewEmployees(c.db, empPayload(HEADERS, rows, { createDepartments: true }));
    assert.equal(withCreate.rows[3].status, 'ready');
    assert.deepEqual(withCreate.summary.departmentsToCreate, ['Sales']);
  });

  test('existing Employee IDs are duplicates (or updates); in-file duplicates are errors', () => {
    const c = setup();
    const existing = c.emp({ employeeNumber: 'EMP-2001', phone: '111' });
    const rows = [
      ['EMP-2001', '', 'Eve', 'Employee', '', 'Active', 'Operations', '', '2025-01-01', ''],
      ['EMP-2002', '', 'New', 'One', '', '', 'Operations', '', '2026-01-05', ''],
      ['EMP-2002', '', 'New', 'Two', '', '', 'Operations', '', '2026-01-05', ''],
    ];
    const prev = previewEmployees(c.db, empPayload(HEADERS, rows));
    assert.equal(prev.rows[0].status, 'duplicate');
    assert.equal(prev.rows[1].status, 'ready');
    assert.match(prev.rows[2].errors.join(' '), /Duplicate Employee ID in this file/);
    assert.ok(existing.id > 0);

    const updating = previewEmployees(c.db, empPayload(HEADERS, rows, { updateExisting: true }));
    assert.equal(updating.rows[0].status, 'update');
  });
});

describe('import: employee commit', () => {
  const HEADERS = ['Employee ID', 'Title', 'First name', 'Last name', 'Department', 'Reports to', 'Joining date', 'Phone'];

  test('creates employees, new departments once, and links in-file managers', () => {
    const c = setup();
    const rows = [
      ['EMP-3001', 'Dr', 'Sara', 'Ali', 'Sales', '', '2026-01-05', ''],
      ['EMP-3002', 'Mr', 'Omar', 'Rahman', 'Sales', 'EMP-3001', '05/01/2026', ''],
      ['EMP-3003', '', 'Bad', 'Row', 'Sales', '', '', ''],
    ];
    const res = commitEmployees(c.db, empPayload(HEADERS, rows, { createDepartments: true }));
    assert.equal(res.created.length, 2);
    assert.deepEqual(res.departmentsCreated, ['Sales']);
    assert.equal(res.skipped.length, 1);
    assert.ok(res.linked >= 1, 'the in-file manager link is applied in pass two');

    const sales = c.db.prepare("SELECT id FROM departments WHERE name_en = 'Sales'").get();
    assert.ok(sales, 'Sales department created');
    assert.equal(sales.id, c.db.prepare("SELECT department_id FROM employees WHERE employee_number = 'EMP-3001'").get().department_id);
    const sara = peopleService.get(c.db, res.created.find((x) => x.employeeNumber === 'EMP-3001').id);
    const omar = peopleService.get(c.db, res.created.find((x) => x.employeeNumber === 'EMP-3002').id);
    assert.equal(omar.reports_to_id, sara.id);
    assert.equal(omar.joining_date, '2026-01-05', 'dd/mm/yyyy converted to ISO');
    assert.equal(peopleService.list(c.db, { q: 'Dr' }).rows.some((r) => r.employee_number === 'EMP-3001'), true, 'Title searchable after import');
  });

  test('update mode overwrites only the fields present in the file', () => {
    const c = setup();
    const existing = c.emp({ employeeNumber: 'EMP-4001', phone: '111', status: 'Suspended' });
    const rows = [['EMP-4001', '', existing.first_name, existing.last_name, 'Operations', '', existing.joining_date, '222']];
    const res = commitEmployees(c.db, empPayload(HEADERS, rows, { updateExisting: true }));
    assert.equal(res.updated.length, 1);
    const after = peopleService.get(c.db, existing.id);
    assert.equal(after.phone, '222');
    assert.equal(after.status, 'Suspended', 'a blank status cell does not reset the stored status');
  });
});

describe('import: departments', () => {
  const HEADERS = ['Department name', 'الاسم بالعربية', 'Parent department', 'Head (Employee ID)'];

  test('creates departments with parent and head linked in the second pass', () => {
    const c = setup();
    const mgrNumber = peopleService.get(c.db, c.mgr.id).employee_number;
    const rows = [
      ['Human Resources', 'الموارد البشرية', '', mgrNumber],
      ['Recruiting', 'التوظيف', 'Human Resources', ''],
      ['Operations', 'العمليات', '', ''],
    ];
    const prev = previewDepartments(c.db, deptPayload(HEADERS, rows));
    assert.equal(prev.rows[0].status, 'ready');
    assert.equal(prev.rows[2].status, 'duplicate');

    const res = commitDepartments(c.db, deptPayload(HEADERS, rows));
    assert.equal(res.created.length, 2);
    assert.equal(res.skipped.length, 1);
    const hr = res.created.find((x) => x.nameEn === 'Human Resources');
    const rec = c.db.prepare("SELECT * FROM departments WHERE name_en = 'Recruiting'").get();
    assert.equal(rec.parent_id, hr.id);
    assert.equal(c.db.prepare('SELECT head_employee_id FROM departments WHERE id = ?').get(hr.id).head_employee_id, c.mgr.id);
  });
});

describe('import: HTTP round trip', () => {
  test('parse -> preview -> commit over the API, plus the template download', async () => {
    const { server, attendanceToken } = createServer({ dbFile: ':memory:' });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${server.address().port}`;
    const req = async (method, path, body) => {
      const res = await fetch(base + path, {
        method,
        headers: { 'Content-Type': 'application/json', 'X-Attendance-Token': attendanceToken },
        body: body ? JSON.stringify(body) : undefined,
      });
      const text = await res.text();
      let json = null;
      try { json = JSON.parse(text); } catch { /* csv */ }
      return { status: res.status, text, json };
    };
    try {
      const tpl = await req('GET', '/api/import/employees/template');
      assert.equal(tpl.status, 200);
      assert.ok(tpl.text.includes('Employee ID'), 'template downloads as CSV');

      const csv = 'Employee ID,Title,First name,Last name,Joining date\nEMP-9001,Ms,Ada,Lovelace,2026-01-05\n';
      const parsed = await req('POST', '/api/import/parse', {
        dataBase64: Buffer.from(csv, 'utf8').toString('base64'), fileName: 'staff.csv', dataset: 'employees',
      });
      assert.equal(parsed.status, 200);
      assert.equal(parsed.json.headers[2], 'First name');
      assert.equal(parsed.json.suggestedMapping.firstName, 2);

      const payload = { headers: parsed.json.headers, rows: parsed.json.rows, mapping: parsed.json.suggestedMapping, options: {} };
      const prev = await req('POST', '/api/import/employees/preview', payload);
      assert.equal(prev.json.summary.ready, 1);
      const committed = await req('POST', '/api/import/employees/commit', payload);
      assert.equal(committed.json.created.length, 1);
      assert.equal(committed.json.created[0].employeeNumber, 'EMP-9001');
    } finally {
      server.close();
    }
  });
});
