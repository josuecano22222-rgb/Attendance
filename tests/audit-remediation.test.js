// Regression tests for the Dec 2026 technical audit (defects A-02 … A-33).
// Each test names the audit finding it pins. Written before the fixes.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setup } from './helpers.js';
import { weekday, dateRange } from '../src/core/dates.js';
import { peopleService } from '../src/services/people.js';
import * as leave from '../src/services/leave.js';
import * as att from '../src/services/attendance.js';
import { monthlySheet } from '../src/services/reports.js';
import {
  upsertEntitlement, ensureYearAllocations, entitlementYearAmount, listEntitlements,
  listCompCredits, scanCompCredits, leavePatternService, applyYearEndCarryOver,
} from '../src/services/leavesettings.js';
import { dayOffService } from '../src/services/dayoffs.js';
import { setSetting } from '../src/services/common.js';
import { shapeArabic, visualRuns } from '../src/services/export.js';
import { previewEmployees, commitEmployees, suggestMapping, FIELDS } from '../src/services/import.js';
import { createBackupBuffer, restoreBackup } from '../src/services/backup.js';

const pub = (name) => fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public', name), 'utf8');
const seedAtt = (db, employeeId, date, status = 'P') => {
  const now = new Date().toISOString();
  return Number(db.prepare(
    "INSERT INTO attendance (employee_id, att_date, status, source, created_at, updated_at) VALUES (?, ?, ?, 'Manual', ?, ?)",
  ).run(employeeId, date, status, now, now).lastInsertRowid);
};
const period2027 = (db, empId, typeId) =>
  leave.leaveSummary(db, empId).find((s) => s.leaveTypeId === typeId).periods.find((p) => p.fromDate === '2027-01-01');

describe('A-02/A-03: monthly register respects employment boundaries', () => {
  test('a leaver still appears for months they worked, with blank days after leaving', () => {
    const { db, clock, emp } = setup();
    const e = emp({ joiningDate: '2026-01-01' });
    seedAtt(db, e.id, '2026-12-01', 'P');
    db.prepare("UPDATE employees SET status = 'Left', relieving_date = '2026-12-15' WHERE id = ?").run(e.id);
    const sheet = monthlySheet(db, clock, { month: '2026-12' });
    const row = sheet.rows.find((r) => r.id === e.id);
    assert.ok(row, 'leaver must appear in December 2026 (default filter)');
    assert.equal(row.cells.find((c) => c.date === '2026-12-01').code, 'P');
    assert.ok(row.cells.filter((c) => c.date > '2026-12-15').every((c) => c.code === ''), 'days after relieving are blank, not unmarked');
    const next = monthlySheet(db, clock, { month: '2027-02' });
    assert.ok(!next.rows.some((r) => r.id === e.id), 'leaver does not appear after employment ends');
  });

  test('days before joining are blank and never counted as unmarked', () => {
    const { db, clock, emp } = setup();
    const e = emp({ joiningDate: '2026-12-16' });
    const sheet = monthlySheet(db, clock, { month: '2026-12' });
    const row = sheet.rows.find((r) => r.id === e.id);
    assert.ok(row);
    assert.ok(row.cells.filter((c) => c.date < '2026-12-16').every((c) => c.code === ''), 'pre-joining days blank (incl. weekends)');
    const workingDays = dateRange('2026-12-16', '2026-12-31').filter((d) => ![0, 6].includes(weekday(d))).length;
    assert.equal(row.cells.filter((c) => c.code === '-').length, workingDays, 'unmarked counts only employed working days');
  });

  test('an explicit status filter still narrows the register', () => {
    const { db, clock, emp } = setup();
    const e = emp({ joiningDate: '2026-01-01' });
    db.prepare("UPDATE employees SET status = 'Left', relieving_date = '2026-12-15' WHERE id = ?").run(e.id);
    assert.ok(!monthlySheet(db, clock, { month: '2026-12', status: 'Active' }).rows.some((r) => r.id === e.id));
    assert.ok(monthlySheet(db, clock, { month: '2026-12', status: 'Left' }).rows.some((r) => r.id === e.id));
    assert.ok(monthlySheet(db, clock, { month: '2026-12', status: 'all' }).rows.some((r) => r.id === e.id));
  });
});

describe('A-11: automatic employee numbering skips used numbers', () => {
  test('a manual EMP-xxxx ahead of the counter does not jam auto-numbering', () => {
    const { db, emp } = setup();
    emp(); // consumes EMP-0002 (manager was 0001), counter now at 3
    const manual = peopleService.create(db, {
      firstName: 'Manual', lastName: 'Entry', joiningDate: '2025-01-01', employeeNumber: 'EMP-0003',
    });
    assert.equal(manual.employee_number, 'EMP-0003');
    const auto = emp({ firstName: 'Auto' });
    assert.equal(auto.employee_number, 'EMP-0004', 'skips the manually taken number');
    const next = emp({ firstName: 'Next' });
    assert.equal(next.employee_number, 'EMP-0005', 'counter keeps moving after the skip');
  });
});

describe('A-09: leave range length is capped before any day-by-day work', () => {
  test('a request to year 2127 is rejected immediately with a clear error', () => {
    const { db, clock, annual, mgr, emp } = setup();
    const e = emp();
    const v = leave.validateApplication(db, clock, {
      employeeId: e.id, leaveTypeId: annual.id,
      fromDate: '2027-01-01', toDate: '2127-01-01', approverId: mgr.id,
    });
    assert.ok(v.errors.some((x) => /too long/i.test(x)), `expected a range error, got: ${v.errors.join('; ')}`);
    assert.equal(v.calc, undefined, 'no day-by-day calculation runs for an over-long range');
  });

  test('a normal two-week request still validates', () => {
    const { db, clock, annual, mgr, emp } = setup();
    const e = emp();
    leave.createAllocation(db, clock, { employeeId: e.id, leaveTypeId: annual.id, fromDate: '2027-01-01', toDate: '2027-12-31', leaves: 10 });
    const v = leave.validateApplication(db, clock, {
      employeeId: e.id, leaveTypeId: annual.id, fromDate: '2027-03-15', toDate: '2027-03-19', approverId: mgr.id,
    });
    assert.deepEqual(v.errors, []);
    assert.equal(v.calc.days, 5);
  });
});

describe('A-16: approval recalculates days and stores the recalculated total', () => {
  test('weekend change between submit and approve is reflected in total_days and the ledger', () => {
    const { db, clock, annual, mgr, emp } = setup();
    const e = emp();
    leave.createAllocation(db, clock, { employeeId: e.id, leaveTypeId: annual.id, fromDate: '2027-01-01', toDate: '2027-12-31', leaves: 10 });
    const { application } = leave.submitLeave(db, clock, {
      employeeId: e.id, leaveTypeId: annual.id, fromDate: '2027-03-12', toDate: '2027-03-15', approverId: mgr.id,
    });
    assert.equal(application.total_days, 2, 'Fri+Mon with a Sat/Sun weekend');
    setSetting(db, 'weekly_off', '[6]'); // Sunday becomes a working day
    const approved = leave.approveLeave(db, clock, application.id, { approverId: mgr.id });
    assert.equal(approved.total_days, 3, 'stored total updated to the recalculated value');
    const debited = Math.abs(leave.ledgerRows(db, { employeeId: e.id }).filter((r) => r.transaction_type === 'application').reduce((s, r) => s + r.leaves, 0));
    assert.equal(debited, 3, 'ledger debit equals the stored total');
  });
});

describe('A-08: direct allocations can be reversed', () => {
  test('reversing an unused direct grant zeroes it and cancels the allocation', () => {
    const { db, clock, annual, emp } = setup();
    const e = emp();
    const { allocationId } = leave.createAllocation(db, clock, {
      employeeId: e.id, leaveTypeId: annual.id, fromDate: '2027-01-01', toDate: '2027-12-31', leaves: 10,
    });
    const res = leave.reverseAllocation(db, clock, allocationId);
    assert.equal(res.reversed, allocationId);
    assert.equal(leave.ledgerBalance(db, e.id, annual.id), 0);
    assert.equal(db.prepare('SELECT status FROM leave_allocations WHERE id = ?').get(allocationId).status, 'Cancelled');
    assert.throws(() => leave.reverseAllocation(db, clock, allocationId), /already/i);
  });

  test('reversing a partly used grant is refused until the leave is cancelled', () => {
    const { db, clock, annual, mgr, emp } = setup();
    const e = emp();
    const { allocationId } = leave.createAllocation(db, clock, {
      employeeId: e.id, leaveTypeId: annual.id, fromDate: '2027-01-01', toDate: '2027-12-31', leaves: 5,
    });
    const { application } = leave.submitLeave(db, clock, {
      employeeId: e.id, leaveTypeId: annual.id, fromDate: '2027-03-15', toDate: '2027-03-16', approverId: mgr.id,
    });
    leave.approveLeave(db, clock, application.id, { approverId: mgr.id });
    assert.throws(() => leave.reverseAllocation(db, clock, allocationId), /used/i);
    leave.cancelLeave(db, clock, application.id, {});
    leave.reverseAllocation(db, clock, allocationId);
    assert.equal(leave.ledgerBalance(db, e.id, annual.id), 0);
  });

  test('entitlement-created allocations cannot be reversed directly (remove the rule instead)', () => {
    const { db, clock, annual, emp } = setup();
    const e = emp();
    upsertEntitlement(db, clock, e.id, annual.id, { daysPerYear: 10, accrualMode: 'upfront' });
    const alloc = db.prepare('SELECT id FROM leave_allocations WHERE employee_id = ? AND from_date = ?').get(e.id, '2027-01-01');
    assert.throws(() => leave.reverseAllocation(db, clock, alloc.id), /entitlement/i);
  });
});

describe('A-05/A-06: monthly accrual grows and entitlement edits adjust balances', () => {
  test('monthly accrual tops up as the year progresses', () => {
    const { db, annual, emp } = setup();
    let today = '2027-03-10';
    const clock = { today: () => today, now: () => `${today}T09:00:00.000Z` };
    const e = emp();
    upsertEntitlement(db, clock, e.id, annual.id, { daysPerYear: 24, accrualMode: 'monthly' });
    const ent = listEntitlements(db, e.id)[0];
    const march = entitlementYearAmount(db, ent, 2027, '2027-03-10');
    assert.equal(period2027(db, e.id, annual.id).available, march);

    today = '2027-10-01';
    ensureYearAllocations(db, clock, e.id, 2027);
    const october = entitlementYearAmount(db, ent, 2027, '2027-10-01');
    assert.ok(october > march, 'accrual grows after March');
    assert.equal(period2027(db, e.id, annual.id).available, october, 'ledger topped up to the October accrual');

    today = '2027-12-31';
    ensureYearAllocations(db, clock, e.id, 2027);
    assert.equal(period2027(db, e.id, annual.id).available, 24, 'full 24 days by year end');
  });

  test('raising then lowering an upfront entitlement posts adjustment entries', () => {
    const { db, clock, annual, emp } = setup();
    const e = emp();
    upsertEntitlement(db, clock, e.id, annual.id, { daysPerYear: 24, accrualMode: 'upfront' });
    assert.equal(period2027(db, e.id, annual.id).available, 24);

    upsertEntitlement(db, clock, e.id, annual.id, { daysPerYear: 30, accrualMode: 'upfront' });
    assert.equal(period2027(db, e.id, annual.id).available, 30, 'raise takes effect immediately');
    assert.ok(leave.ledgerRows(db, { employeeId: e.id }).some((r) => r.transaction_type === 'adjustment' && r.leaves > 0));

    upsertEntitlement(db, clock, e.id, annual.id, { daysPerYear: 20, accrualMode: 'upfront' });
    assert.equal(period2027(db, e.id, annual.id).available, 20, 'lowering reduces the balance via adjustment');
    assert.ok(leave.ledgerRows(db, { employeeId: e.id }).some((r) => r.transaction_type === 'adjustment' && r.leaves < 0));
  });
});

describe('A-07: year-end carry-over applies the cap and expires the rest', () => {
  test('unused days carry up to the cap into the next year; the remainder expires; idempotent', () => {
    const { db, annual, emp } = setup();
    let today = '2027-03-10';
    const clock = { today: () => today, now: () => `${today}T09:00:00.000Z` };
    const e = emp();
    upsertEntitlement(db, clock, e.id, annual.id, { daysPerYear: 24, accrualMode: 'upfront', carryoverDays: 5 });

    today = '2028-01-10';
    const result = applyYearEndCarryOver(db, clock, 2027);
    assert.equal(result.length, 1);
    assert.equal(result[0].carried, 5);
    assert.equal(result[0].expired, 19);

    const p27 = period2027(db, e.id, annual.id);
    assert.equal(p27.expired, 24, 'the whole unused balance leaves the 2027 period (19 forfeited + 5 carried)');
    assert.equal(p27.available, 0);
    const replaced = db.prepare('SELECT to_date FROM leave_allocations WHERE employee_id = ? AND from_date = ?').get(e.id, '2028-01-01');
    const p28 = leave.leaveSummary(db, e.id).find((s) => s.leaveTypeId === annual.id).periods.find((p) => p.fromDate === '2028-01-01');
    assert.ok(replaced, '2028 allocation exists');
    assert.equal(p28.total, 29, '2028 upfront 24 + 5 carried');

    const again = applyYearEndCarryOver(db, clock, 2027);
    assert.equal(again[0].carried, 0);
    assert.equal(again[0].expired, 0);
    assert.equal(period2027(db, e.id, annual.id).expired, 24, 'second run posts nothing new');
  });
});

describe('A-12/A-13: comp credits bank on marking and are revoked on un-marking', () => {
  test('marking a recurring day off banks a credit immediately; deleting the record revokes it', () => {
    const { db, clock, emp } = setup();
    const e = emp();
    dayOffService.create(db, e.id, { kind: 'weekly', weekday: 2 }); // Tuesdays
    const { id } = att.markAttendance(db, clock, { employeeId: e.id, date: '2027-03-09', status: 'P', confirm: true });
    const credits = listCompCredits(db, e.id);
    assert.equal(credits.length, 1, 'credit exists without opening any settings screen');
    assert.equal(credits[0].source, 'on_dayoff');
    assert.equal(credits[0].source_attendance_id, id);

    att.deleteAttendance(db, id, clock);
    assert.equal(listCompCredits(db, e.id).length, 0, 'unused credit revoked with its attendance record');
  });

  test('changing the record away from a working status also revokes an unused credit', () => {
    const { db, clock, emp } = setup();
    const e = emp();
    dayOffService.create(db, e.id, { kind: 'weekly', weekday: 2 });
    const { id } = att.markAttendance(db, clock, { employeeId: e.id, date: '2027-03-09', status: 'P', confirm: true });
    assert.equal(listCompCredits(db, e.id).length, 1);
    att.updateAttendance(db, clock, id, { status: 'A' });
    assert.equal(listCompCredits(db, e.id).length, 0);
  });
});

describe('A-14/A-15: comp credits are consumed by days, and pending excludes comp-funded leave', () => {
  test('a 1-day credit funds two half days; cancelling one restores its half', () => {
    const { db, clock, annual, mgr, emp } = setup();
    const e = emp();
    leavePatternService.create(db, clock, e.id, { leaveTypeId: annual.id, kind: 'yearly_range', month: 8, startDay: 10, durationDays: 1 });
    seedAtt(db, e.id, '2026-08-10', 'P');
    scanCompCredits(db, clock, e.id, { fromDate: '2026-01-01', toDate: '2026-12-31' });
    const [credit] = listCompCredits(db, e.id);
    assert.equal(credit.days, 1);

    leave.createAllocation(db, clock, { employeeId: e.id, leaveTypeId: annual.id, fromDate: '2027-01-01', toDate: '2027-12-31', leaves: 10 });
    const half = (date) => leave.submitLeave(db, clock, {
      employeeId: e.id, leaveTypeId: annual.id, fromDate: date, toDate: date,
      halfDay: true, halfDayDate: date, compCreditId: credit.id, approverId: mgr.id,
    }).application;

    const first = half('2027-03-15');
    const summary = leave.leaveSummary(db, e.id).find((s) => s.leaveTypeId === annual.id);
    assert.equal(summary.available, summary.balance, 'comp-funded pending leave does not reduce available balance (A-15)');

    leave.approveLeave(db, clock, first.id, { approverId: mgr.id });
    let row = listCompCredits(db, e.id)[0];
    assert.equal(row.used_days, 0.5, 'half day consumed half the credit (A-14)');

    const second = half('2027-03-16');
    leave.approveLeave(db, clock, second.id, { approverId: mgr.id });
    row = listCompCredits(db, e.id)[0];
    assert.equal(row.used_days, 1, 'second half day exhausts the credit');

    assert.throws(() => leave.submitLeave(db, clock, {
      employeeId: e.id, leaveTypeId: annual.id, fromDate: '2027-03-17', toDate: '2027-03-17', compCreditId: credit.id, approverId: mgr.id,
    }), /credit/i, 'exhausted credit refused at submit');

    leave.cancelLeave(db, clock, second.id, {});
    row = listCompCredits(db, e.id)[0];
    assert.equal(row.used_days, 0.5, 'cancelling restores exactly the cancelled half');
  });

  test('a credit cannot be promised to two open requests at submit time', () => {
    const { db, clock, annual, mgr, emp } = setup();
    const e = emp();
    leavePatternService.create(db, clock, e.id, { leaveTypeId: annual.id, kind: 'yearly_range', month: 8, startDay: 10, durationDays: 1 });
    seedAtt(db, e.id, '2026-08-10', 'P');
    scanCompCredits(db, clock, e.id, { fromDate: '2026-01-01', toDate: '2026-12-31' });
    const [credit] = listCompCredits(db, e.id);
    leave.submitLeave(db, clock, {
      employeeId: e.id, leaveTypeId: annual.id, fromDate: '2027-03-15', toDate: '2027-03-15', compCreditId: credit.id, approverId: mgr.id,
    });
    assert.throws(() => leave.submitLeave(db, clock, {
      employeeId: e.id, leaveTypeId: annual.id, fromDate: '2027-03-16', toDate: '2027-03-16', compCreditId: credit.id, approverId: mgr.id,
    }), /credit/i, 'second full-day request against the same 1-day credit refused at submit');
  });
});

describe('A-31: tracking start applies to single and bulk marking, not only range marking', () => {
  test('single mark before tracking start is refused; bulk mark skips with the reason', () => {
    const { db, clock, emp } = setup();
    setSetting(db, 'attendance_tracking_start', '2027-03-01');
    const e = emp();
    assert.throws(() => att.markAttendance(db, clock, { employeeId: e.id, date: '2027-02-16', status: 'P' }), /tracking/i);
    const res = att.markBulk(db, clock, { date: '2027-02-16', employeeIds: [e.id], status: 'P' });
    assert.equal(res.created.length, 0);
    assert.ok(res.skipped.some((s) => /tracking/i.test(s.reason)), JSON.stringify(res.skipped));
  });
});

describe('A-17 (service): list limits are explicit instead of silently fixed', () => {
  test('listAttendance honours an explicit limit; limit 0 means all matching rows', () => {
    const { db, emp } = setup();
    const e = emp();
    seedAtt(db, e.id, '2027-03-01', 'P');
    seedAtt(db, e.id, '2027-03-02', 'P');
    seedAtt(db, e.id, '2027-03-03', 'P');
    assert.equal(att.listAttendance(db, { limit: 2 }).length, 2);
    assert.equal(att.listAttendance(db, { limit: 0 }).length, 3, 'exports can request the full set');
  });

  test('ledgerRows filters in SQL and only returns matching rows', () => {
    const { db, clock, annual, emp } = setup();
    const a = emp({ firstName: 'Aya' });
    const b = emp({ firstName: 'Bilal' });
    leave.createAllocation(db, clock, { employeeId: a.id, leaveTypeId: annual.id, fromDate: '2027-01-01', toDate: '2027-12-31', leaves: 3 });
    leave.createAllocation(db, clock, { employeeId: b.id, leaveTypeId: annual.id, fromDate: '2027-01-01', toDate: '2027-12-31', leaves: 4 });
    const rows = leave.ledgerRows(db, { employeeId: a.id, leaveTypeId: annual.id });
    assert.ok(rows.length === 1 && rows[0].employee_id === a.id);
    assert.equal(rows[0].running_balance, 3);
  });
});

describe('A-20: block-list department ids are validated', () => {
  test('a non-numeric department id is rejected instead of blocking everyone', () => {
    const { db } = setup();
    assert.throws(
      () => leave.blockListService.create(db, { fromDate: '2027-03-01', toDate: '2027-03-02', departmentId: 'abc' }),
      /department/i,
    );
    assert.throws(
      () => leave.blockListService.create(db, { fromDate: '2027-03-01', toDate: '2027-03-02', departmentId: 99999 }),
      /not found/i,
    );
    const ok = leave.blockListService.create(db, { fromDate: '2027-03-01', toDate: '2027-03-02', departmentId: '' });
    assert.ok(ok.id > 0, 'blank department (company-wide) still works');
  });
});

describe('A-22: import slash dates honour a chosen format', () => {
  const payload = (options) => ({
    headers: ['First name', 'Joining date'],
    rows: [['Zed', '01/02/2027']],
    mapping: suggestMapping(['First name', 'Joining date'], FIELDS.employees),
    options,
  });
  test('MDY reads 01/02/2027 as 2027-01-02; default DMY reads it as 2027-02-01', () => {
    const c1 = setup();
    commitEmployees(c1.db, payload({ dateFormat: 'MDY' }));
    assert.equal(c1.db.prepare("SELECT joining_date FROM employees WHERE first_name = 'Zed'").get().joining_date, '2027-01-02');

    const c2 = setup();
    commitEmployees(c2.db, payload({}));
    assert.equal(c2.db.prepare("SELECT joining_date FROM employees WHERE first_name = 'Zed'").get().joining_date, '2027-02-01', 'day/month remains the default');
  });
});

describe('A-04 (unit): Arabic visual runs keep digits intact and in reading order', () => {
  test('visualRuns orders RTL runs and never reverses digit sequences', () => {
    const runs = visualRuns('حضور 2027 محمد');
    assert.deepEqual(runs.map((r) => r.text), [shapeArabic('محمد'), ' 2027 ', shapeArabic('حضور')]);
    assert.ok(runs[1].text.includes('2027'), 'digits stay 2027, never 7202');
    assert.equal(shapeArabic('Report 2027'), 'Report 2027', 'Latin text untouched');
  });
});

describe('A-28: restore takes a recovery backup before replacing data', () => {
  test('restoreBackup saves a timestamped copy of the current database first', () => {
    const { db } = setup();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'attend-backups-'));
    const snapshot = createBackupBuffer(db);
    peopleService.create(db, { firstName: 'After', lastName: 'Snapshot', joiningDate: '2025-01-01' });
    const result = restoreBackup(db, snapshot, 'RESTORE', { backupDir: dir });
    assert.ok(result.autoBackup, 'result reports the recovery backup');
    assert.ok(fs.existsSync(path.join(dir, result.autoBackup)), 'pre-restore backup file exists');
    assert.equal(db.prepare("SELECT COUNT(*) n FROM employees WHERE first_name = 'After'").get().n, 0, 'restore applied');
    assert.ok(fs.readdirSync(dir).some((f) => f.endsWith('.sqlite')), 'backup is a real sqlite file');
  });
});

describe('audit remediation: frontend invariants', () => {
  const read = (name) => pub(name);
  test('monthly sheet has an employee-status filter (A-02 UI)', () => {
    const page = read('pages-attendance.js');
    assert.ok(page.includes('id="mstatus"'), 'status select present on the monthly page');
    assert.ok(page.includes("t('empStatus')") || page.includes('t("empStatus")'), 'labelled via i18n');
  });
  test('page searches use a page-local label, not the Ctrl+K palette label (A-24)', () => {
    assert.ok(read('i18n.js').includes('pageSearch'), 'dedicated pageSearch strings exist');
    assert.ok(read('pages-people.js').includes("t('pageSearch')"), 'employees search uses the page label');
    assert.ok(read('tables.js').includes("t('pageSearch')"), 'table-toolbar search uses the page label');
  });
  test('chart axes use distinct integer ticks (A-25)', () => {
    assert.ok(read('core.js').includes('integerTicks'), 'shared integer-tick helper');
  });
  test('phones get a collapsed shell (A-26)', () => {
    assert.ok(read('styles.css').includes('@media (max-width: 480px)'), 'small-phone breakpoint present');
  });
  test('monthly-sheet selection checkboxes carry accessible names (A-33)', () => {
    const tables = read('tables.js');
    assert.ok(tables.includes('tt-sheet-row'), 'sheet row checkbox class present');
    assert.ok(/tt-sheet-row[^`]*aria-label/.test(tables) || tables.includes('tt-sheet-row') && tables.includes('aria-label="${esc(name)}'), 'row checkboxes are labelled with the employee name');
  });
  test('API errors are shown in the UI language (A-23)', async () => {
    const { translateApiMessage } = await import('../public/i18n.js');
    assert.equal(translateApiMessage('Employee not found', 'ar'), 'الموظف غير موجود');
    assert.match(translateApiMessage('Employee 42 not found', 'ar'), /42/);
    assert.equal(translateApiMessage('Employee not found', 'en'), 'Employee not found');
    assert.ok(read('core.js').includes('translateApiMessage'), 'api() localizes server error messages');
  });
  test('login gate exists before the app shell boots (A-01 UI)', () => {
    const app = read('app.js');
    assert.ok(app.includes('/auth/status'), 'boot checks auth status first');
    assert.ok(app.includes('renderAuthGate'), 'setup/sign-in gate renders when unauthenticated');
  });
});
