import { describe, test } from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import http from 'node:http';
import { setup } from './helpers.js';
import { peopleService } from '../src/services/people.js';
import * as leave from '../src/services/leave.js';
import * as att from '../src/services/attendance.js';
import { buildCsv, buildPdf, shapeArabic, monthlyTable } from '../src/services/export.js';
import { monthlySheet } from '../src/services/reports.js';
import { setSetting } from '../src/services/common.js';
import { createBackupBuffer, restoreBackup } from '../src/services/backup.js';
import { createServer } from '../src/server.js';

const apply = (c, e, type, from, to, extra = {}) =>
  leave.submitLeave(c.db, c.clock, { employeeId: e.id, leaveTypeId: type.id, fromDate: from, toDate: to, approverId: c.mgr.id, ...extra });

describe('D02: leave balances are period-aware', () => {
  test('a 2027 grant cannot cover 2026 leave; each period keeps its own balance', () => {
    const c = setup();
    const e = c.emp();
    leave.createAllocation(c.db, c.clock, { employeeId: e.id, leaveTypeId: c.annual.id, fromDate: '2027-01-01', toDate: '2027-12-31', leaves: 5 });
    const { application, warnings } = apply(c, e, c.annual, '2026-06-15', '2026-06-16');
    assert.ok(warnings.some((w) => /No Annual allocation covers 2026-06-15/.test(w)), warnings.join('; '));
    assert.throws(() => leave.approveLeave(c.db, c.clock, application.id, { approverId: c.mgr.id }), /No Annual allocation covers/);

    leave.createAllocation(c.db, c.clock, { employeeId: e.id, leaveTypeId: c.annual.id, fromDate: '2026-01-01', toDate: '2026-12-31', leaves: 3 });
    leave.approveLeave(c.db, c.clock, application.id, { approverId: c.mgr.id });
    const summary = leave.leaveSummary(c.db, e.id).find((s) => s.leaveTypeId === c.annual.id);
    const p26 = summary.periods.find((p) => p.fromDate === '2026-01-01');
    const p27 = summary.periods.find((p) => p.fromDate === '2027-01-01');
    assert.equal(p26.used, 2);
    assert.equal(p26.available, 1);
    assert.equal(p27.used, 0, '2027 grant untouched by 2026 leave');
    assert.equal(p27.available, 5);
  });

  test('leave crossing a year boundary draws one day from each period', () => {
    const c = setup();
    const e = c.emp();
    leave.createAllocation(c.db, c.clock, { employeeId: e.id, leaveTypeId: c.annual.id, fromDate: '2026-01-01', toDate: '2026-12-31', leaves: 5 });
    leave.createAllocation(c.db, c.clock, { employeeId: e.id, leaveTypeId: c.annual.id, fromDate: '2027-01-01', toDate: '2027-12-31', leaves: 5 });
    const { application } = apply(c, e, c.annual, '2026-12-31', '2027-01-01');
    leave.approveLeave(c.db, c.clock, application.id, { approverId: c.mgr.id });
    const summary = leave.leaveSummary(c.db, e.id).find((s) => s.leaveTypeId === c.annual.id);
    assert.equal(summary.periods[0].used, 1);
    assert.equal(summary.periods[1].used, 1);
    const ledger = leave.ledgerRows(c.db, { employeeId: e.id, leaveTypeId: c.annual.id });
    assert.equal(ledger.length, 4, '2 allocations + 2 period-segment debits');
    assert.ok(ledger.every((r) => r.running_balance <= 5), 'running balance never mixes periods');
  });
});

describe('D03: only the assigned approver can decide', () => {
  test('another employee cannot be recorded as approver at submit, approve or reject', () => {
    const c = setup();
    const e = c.emp();
    const other = c.emp({ firstName: 'Other' });
    assert.throws(
      () => leave.submitLeave(c.db, c.clock, { employeeId: e.id, leaveTypeId: c.annual.id, fromDate: '2027-03-16', toDate: '2027-03-16', approverId: other.id }),
      /Only the assigned approver \(Mona Manager\)/,
    );
    leave.createAllocation(c.db, c.clock, { employeeId: e.id, leaveTypeId: c.annual.id, fromDate: '2027-01-01', toDate: '2027-12-31', leaves: 5 });
    const { application } = apply(c, e, c.annual, '2027-03-16', '2027-03-16');
    assert.throws(() => leave.approveLeave(c.db, c.clock, application.id, { approverId: other.id }), /Only the assigned approver/);
    assert.throws(() => leave.rejectLeave(c.db, c.clock, application.id, { approverId: other.id, note: 'No' }), /Only the assigned approver/);
    leave.approveLeave(c.db, c.clock, application.id, { approverId: c.mgr.id });
  });
});

describe('D04: one period cannot be granted twice', () => {
  test('a direct grant blocks a policy grant for the same type and period (and vice versa)', () => {
    const c = setup();
    const p = leave.policyService.create(c.db, c.clock, { name: 'Std', rows: [{ leaveTypeId: c.annual.id, annual: 10 }] });
    leave.policyService.submit(c.db, c.clock, p.id);

    const e1 = c.emp({ firstName: 'Direct' });
    leave.createAllocation(c.db, c.clock, { employeeId: e1.id, leaveTypeId: c.annual.id, fromDate: '2027-01-01', toDate: '2027-12-31', leaves: 5 });
    assert.throws(
      () => leave.assignPolicy(c.db, c.clock, { employeeId: e1.id, policyId: p.id, fromDate: '2027-01-01', toDate: '2027-12-31' }),
      /already has a Annual allocation/,
    );
    // A different leave type in the same period is not a double grant.
    leave.createAllocation(c.db, c.clock, { employeeId: e1.id, leaveTypeId: c.casual.id, fromDate: '2027-06-01', toDate: '2027-06-30', leaves: 2 });

    const e2 = c.emp({ firstName: 'Policy' });
    leave.assignPolicy(c.db, c.clock, { employeeId: e2.id, policyId: p.id, fromDate: '2027-01-01', toDate: '2027-12-31' });
    assert.throws(
      () => leave.createAllocation(c.db, c.clock, { employeeId: e2.id, leaveTypeId: c.annual.id, fromDate: '2027-06-01', toDate: '2027-06-30', leaves: 2 }),
      /overlapping period \(assignment #/,
    );
  });
});

describe('D05/D06: locked employee ID and backdating on edit/delete', () => {
  test('changing Employee ID via the API is refused', () => {
    const c = setup();
    const e = c.emp();
    assert.throws(
      () => peopleService.update(c.db, e.id, { firstName: 'Eve', joiningDate: '2025-01-01', employeeNumber: 'EMP-9999' }),
      /Employee ID cannot be changed/,
    );
    peopleService.update(c.db, e.id, { firstName: 'Eve', joiningDate: '2025-01-01', employeeNumber: e.employee_number });
  });

  test('attendance older than the backdating limit cannot be edited or deleted', () => {
    const c = setup('2027-03-10');
    const e = c.emp();
    const { id } = att.markAttendance(c.db, c.clock, { employeeId: e.id, date: '2027-03-09', status: 'P' });
    att.updateAttendance(c.db, c.clock, id, { status: 'L' });
    const later = { today: () => '2027-05-01', now: () => '2027-05-01T09:00:00.000Z' };
    assert.throws(() => att.updateAttendance(c.db, later, id, { status: 'A' }), /at most 31 days back/);
    assert.throws(() => att.deleteAttendance(c.db, id, later), /at most 31 days back/);
    att.deleteAttendance(c.db, id, c.clock);
  });
});

describe('D11: date-range marking is one transaction with a full skip list', () => {
  test('preview lists skips; a future date aborts the whole range; commit saves the plan', () => {
    const c = setup('2027-03-16');
    const e1 = c.emp({ firstName: 'One' });
    const e2 = c.emp({ firstName: 'Two' });
    att.markAttendance(c.db, c.clock, { employeeId: e1.id, date: '2027-03-15', status: 'P' });
    const preview = att.previewAttendanceRange(c.db, c.clock, { from: '2027-03-15', to: '2027-03-16', employeeIds: [e1.id, e2.id], status: 'P' });
    assert.equal(preview.planned.length, 3);
    assert.equal(preview.skipped.length, 1);
    assert.equal(preview.skipped[0].reason, 'Already marked');

    const before = c.db.prepare('SELECT COUNT(*) n FROM attendance').get().n;
    assert.throws(
      () => att.markAttendanceRange(c.db, c.clock, { from: '2027-03-16', to: '2027-03-20', employeeIds: [e2.id], status: 'P' }),
      /future date/,
    );
    assert.equal(c.db.prepare('SELECT COUNT(*) n FROM attendance').get().n, before, 'nothing saved for a failing range');

    const r = att.markAttendanceRange(c.db, c.clock, { from: '2027-03-15', to: '2027-03-16', employeeIds: [e1.id, e2.id], status: 'P' });
    assert.equal(r.createdCount, 3);
    assert.equal(r.skipped.length, 1);
  });
});

describe('D15/D30/D32: export safety, tracking start, counted-record filters', () => {
  test('CSV formula cells are neutralised; real numbers are untouched', () => {
    const csv = buildCsv({
      columns: [{ label: 'Name' }, { label: 'Value' }],
      rows: [['=2+5', '=cmd'], ['+SUM(A1)', '@handle'], ['-5', -5], ['plain', 3.5]],
      opts: {}, today: '2027-03-10',
    });
    assert.ok(csv.includes("'=2+5,'=cmd"), csv);
    assert.ok(csv.includes("'+SUM(A1),'@handle"), csv);
    assert.ok(csv.includes("'-5,-5"), 'numeric -5 stays a number');
    assert.ok(csv.includes('plain,3.5'));
  });

  test('days before the tracking start are not counted as missing', () => {
    const c = setup('2027-03-10');
    const e = c.emp();
    setSetting(c.db, 'attendance_tracking_start', '2027-03-01');
    const counts = att.presentDayCounts(c.db, c.clock, e.id, { from: '2027-01-01', to: '2027-03-10' });
    assert.equal(counts.from, '2027-03-01');
    const daily = att.dailyStatus(c.db, c.clock, '2027-02-15');
    assert.equal(daily.summary.missing, 0);
    assert.equal(daily.summary.before, daily.summary.active);
  });

  test('attendance list filters by code sets and late entries (dashboard card links)', () => {
    const c = setup('2027-03-16');
    const e = c.emp();
    att.markAttendance(c.db, c.clock, { employeeId: e.id, date: '2027-03-15', status: 'P' });
    att.markAttendance(c.db, c.clock, { employeeId: e.id, date: '2027-03-16', status: 'L', lateEntry: true });
    assert.equal(att.listAttendance(c.db, { codes: 'P,L,TA,TC' }).length, 2);
    assert.equal(att.listAttendance(c.db, { late: '1' }).length, 1);
  });
});

describe('D43: backup and restore', () => {
  test('a backup restores identical data into a fresh database', () => {
    const c = setup();
    const e = c.emp();
    const buffer = createBackupBuffer(c.db);
    assert.ok(buffer.subarray(0, 15).toString() === 'SQLite format 3');
    const target = setup();
    target.emp({ firstName: 'Extra' });
    assert.throws(() => restoreBackup(target.db, buffer, 'DELETE'), /type RESTORE/);
    const r = restoreBackup(target.db, buffer, 'RESTORE');
    assert.equal(r.ok, true);
    assert.equal(peopleService.get(target.db, e.id).id, e.id);
    assert.equal(target.db.prepare('SELECT COUNT(*) n FROM employees WHERE first_name = ?').get('Extra').n, 0);
    assert.throws(() => restoreBackup(target.db, Buffer.from('not a database'), 'RESTORE'), /not a SQLite|integrity|could not be read/);
  });
});

describe('D01/D40: HTTP guards', () => {
  test('foreign origin, missing token, text/plain writes and non-object bodies are refused', async () => {
    const { server, ctx, attendanceToken } = createServer({ dbFile: ':memory:' });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${server.address().port}`;
    try {
      peopleService.createDepartment(ctx.db, { nameEn: 'KeepMe' });
      // Foreign origin erase attempt — the audit reproduction.
      let res = await fetch(base + '/api/settings/reset-database', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example' },
        body: JSON.stringify({ confirmation: 'DELETE' }),
      });
      assert.equal(res.status, 403);
      assert.equal(ctx.db.prepare('SELECT COUNT(*) n FROM departments WHERE name_en = ?').get('KeepMe').n, 1, 'database intact');

      // Valid host, but no per-launch token.
      res = await fetch(base + '/api/departments', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ nameEn: 'Nope' }),
      });
      assert.equal(res.status, 403);

      // Token present, but text/plain write.
      res = await fetch(base + '/api/departments', {
        method: 'POST', headers: { 'Content-Type': 'text/plain', 'X-Attendance-Token': attendanceToken }, body: 'nameEn=x',
      });
      assert.equal(res.status, 403);

      // Token + JSON, but the body is an array, not an object (D40).
      res = await fetch(base + '/api/departments', {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Attendance-Token': attendanceToken }, body: '[1,2]',
      });
      assert.equal(res.status, 400);

      // Foreign Host header (raw request; fetch forbids overriding Host).
      const foreignHost = await new Promise((resolve) => {
        const req = http.request(
          { host: '127.0.0.1', port: server.address().port, path: '/api/meta', headers: { Host: 'evil.example' } },
          (r2) => { r2.resume(); r2.on('end', () => resolve(r2.statusCode)); },
        );
        req.end();
      });
      assert.equal(foreignHost, 403);

      // The real UI path still works.
      res = await fetch(base + '/api/departments', {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Attendance-Token': attendanceToken }, body: JSON.stringify({ nameEn: 'Ops' }),
      });
      assert.equal(res.status, 200);
      const backup = await fetch(base + '/api/settings/backup');
      assert.equal(backup.status, 200);
      assert.ok((await backup.arrayBuffer()).byteLength > 0);
    } finally {
      await new Promise((r) => server.close(r));
    }
  });
});

describe('D18: Arabic text is shaped before PDF drawing', () => {
  const hex = (x) => [...x].map((c) => c.codePointAt(0).toString(16)).join(' ');
  test('letters take presentation forms, lam-alef ligates, runs reverse', () => {
    assert.equal(hex(shapeArabic('سلام')), 'fee1 fefc feb3'); // مـلا_final س_initial, visual order
    assert.equal(hex(shapeArabic('حضور')), 'fead feee fec0 fea3');
    assert.equal(hex(shapeArabic('أحمد')), 'feaa fee4 fea3 fe83');
    assert.equal(shapeArabic('Report 2027'), 'Report 2027', 'non-Arabic untouched');
    assert.ok(shapeArabic('حضور 2027').startsWith(' 2027'), 'embedded numbers move to the correct side');
  });
  test('a PDF with Arabic titles and cells builds successfully', async () => {
    const pdf = await buildPdf({
      columns: [{ key: 'name', label: 'الاسم' }, { key: 'n', label: 'العدد' }],
      rows: [['أحمد علي', 3], ['Sara', 1]],
      opts: { line1: 'تقرير الحضور', line2: 'آذار 2027', footer: 'نهاية التقرير' },
      today: '2027-03-10', rtl: true,
    });
    assert.equal(pdf.subarray(0, 5).toString(), '%PDF-');
    assert.ok(pdf.length > 5000);
  });
});

describe('audit UI invariants (static checks for the browser-observed defects)', () => {
  const pub = (f) => fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public', f), 'utf8');
  test('D08/D07/D24: stylesheet carries the hidden rule, bar layout and compliant tokens', () => {
    const css = pub('styles.css');
    assert.ok(css.includes('[hidden] { display: none !important; }'), 'hidden attribute always wins');
    assert.ok(css.includes('.bar-col'), 'dashboard bar columns are laid out');
    assert.ok(css.includes('--accent: #7aa7ff'), 'dark accent reaches 4.5:1');
    assert.ok(css.includes('--absent: #b91c1c'), 'light absent reaches 4.5:1');
  });
  test('D23: no native confirm() calls remain in page code', () => {
    for (const f of ['pages-leave.js', 'pages-people.js', 'pages-attendance.js', 'tables.js', 'app.js']) {
      assert.ok(!/(?<![\w.])confirm\s*\(/.test(pub(f)), `${f} uses the styled confirmAction`);
    }
  });
  test('D09 + universal selection: page actions detected; every table gets selection checkboxes', () => {
    const tables = pub('tables.js');
    assert.ok(tables.includes('this.pageActions'), 'page-declared actions detected');
    assert.ok(tables.includes('this.hasSelection = true'), 'selection enabled on every enhanced table');
    assert.ok(tables.includes('tt-all'), 'header bulk-select checkbox present');
    assert.ok(tables.includes("this.wrap.hasAttribute('data-tt-actions')"), 'init uses this.wrap (a bare wrap threw and silently disabled all table tools)');
    assert.ok(tables.includes('this.pageActions = this.rows.some'), 'constructor uses this.rows (a bare rows threw before init could run)');
    assert.ok(tables.includes("closest('.dialog, .overlay')"), 'dialog tables are excluded from enhancement');
    assert.ok(tables.includes('enhanceSheetSelection'), 'monthly sheet matrix gets checkbox selection too');
  });
  test('fixed shell: page title and filter/tool bars stick while only the content scrolls', () => {
    const css = pub('styles.css');
    assert.ok(css.includes('.page-head'), 'pinned page-title styles present');
    assert.ok(css.includes('position: sticky'), 'sticky positioning used for shell chrome');
    assert.ok(css.includes('top: var(--ph, 0px)'), 'toolbars stick beneath the measured title height');
    assert.ok(pub('core.js').includes('class="page-head"'), 'head() wraps the title in the pinned container');
    assert.ok(pub('app.js').includes('pinShellBars'), 'app stacks the pinned bars by measured height after each render');
  });
  test('D12/D13: required leave-type select; assignment period must be confirmed', () => {
    const leave = pub('pages-leave.js');
    assert.ok(leave.includes('<select name="leaveTypeId" id="lt" required>'), 'required leave-type select');
    assert.ok(leave.includes('confirmPeriod'), 'period confirmation gates assignment');
  });
  test('D20: dashboard legend shows the code once plus the localised name only', () => {
    const people = pub('pages-people.js');
    assert.ok(!people.includes('<b>${esc(s)}</b> ${esc(statusText(s))}'), 'code is not repeated via statusText');
    assert.ok(people.includes("S.lang === 'ar' ? (info?.ar ?? s) : (info?.en ?? s)"), 'legend name follows the UI language');
  });
  test('D38/D16: tooltip stays hidden after click; modal traps focus', () => {
    assert.ok(pub('icons.js').includes('tipSuppressUntil'), 'post-click tooltip suppression');
    assert.ok(pub('core.js').includes('focusables'), 'modal focus trap present');
  });
});

describe('Title first, then the full name (Title is the primary identifier, everywhere)', () => {
  test('monthly sheet rows carry the Title; the register table puts Title before Name', () => {
    const { db, clock, emp } = setup();
    const e = emp({ title: 'Dr', firstName: 'Eve', lastName: 'Stone' });
    const sheet = monthlySheet(db, clock, { month: '2027-03' });
    const row = sheet.rows.find((r) => r.id === e.id);
    assert.equal(row.title, 'Dr');
    assert.equal(row.name, 'Eve Stone', 'the secondary full name is first + last name');
    const empInfo = new Map([[e.id, { title: 'Dr', name: 'Eve', surname: 'Stone' }]]);
    const table = monthlyTable({ rows: [row] }, empInfo, 'en');
    const tableAr = monthlyTable({ rows: [row] }, empInfo, 'ar');
    assert.deepEqual(tableAr.columns.slice(0, 4).map((c) => c.label), ['م', 'اللقب', 'الاسم', 'العائلة'], 'register column names in Arabic');
    assert.equal(tableAr.columns[35].label, 'الحضور (P)');
    assert.equal(tableAr.rows[0][1].v, 'Dr', 'the Title value shows in both modes');
    assert.equal(table.columns[1].label, 'Title');
    assert.ok(table.columns.findIndex((c) => c.label === 'Title') < table.columns.findIndex((c) => c.label === 'Name'), 'Title column precedes the name column');
    assert.equal(table.rows[0][1].v, 'Dr');
    assert.equal(table.rows[0][2].v, 'Eve');
    assert.equal(table.rows[0][3].v, 'Stone');
  });
  test('frontend displays use the shared Title-first label', () => {
    const core = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public', 'core.js'), 'utf8');
    assert.ok(core.includes('export const empLabel'), 'one shared employee label helper');
    assert.ok(core.includes('e.title'), 'the Title leads the shared label');
    const att = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public', 'pages-attendance.js'), 'utf8');
    assert.ok(att.includes('sticky-col-name'), 'monthly sheet has its sticky identity column');
    assert.ok(att.includes('sticky-col-title'), 'the Title is its own sticky column in the monthly sheet');
    assert.ok(!att.includes('sticky-col-cargo'), 'the old cargo column is gone');
  });
});
