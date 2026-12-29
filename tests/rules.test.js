import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { setup } from './helpers.js';
import * as leave from '../src/services/leave.js';
import * as att from '../src/services/attendance.js';
import { peopleService } from '../src/services/people.js';
import { transaction } from '../src/services/common.js';
import { monthlySheet } from '../src/services/reports.js';

const WEEKEND = [0, 6];
const submit = (c, e, type, from, to, extra = {}) =>
  leave.submitLeave(c.db, c.clock, { employeeId: e.id, leaveTypeId: type.id, fromDate: from, toDate: to, approverId: c.mgr.id, ...extra });
const approve = (c, id, by = c.mgr.id) => leave.approveLeave(c.db, c.clock, id, { approverId: by });
const balance = (c, e, type) => leave.ledgerBalance(c.db, e.id, type.id);

describe('leave day math (section 12.7, weekends and holidays)', () => {
  test('weekly offs and holidays are excluded; include-holiday types count them', () => {
    const holidays = new Set(['2027-03-15']);
    const normal = { include_holidays: 0 };
    const r = leave.calcLeaveDays({ from: '2027-03-12', to: '2027-03-16', halfDay: false, leaveType: normal, weekendDays: WEEKEND, holidays });
    assert.equal(r.days, 2);
    assert.deepEqual(r.breakdown.map((b) => b.reason), ['working', 'weekly_off', 'weekly_off', 'holiday', 'working']);
    const withHol = leave.calcLeaveDays({ from: '2027-03-12', to: '2027-03-16', halfDay: false, leaveType: { include_holidays: 1 }, weekendDays: WEEKEND, holidays });
    assert.equal(withHol.days, 5);
  });

  test('a half-day date counts 0.5 and the rest count 1', () => {
    const r = leave.calcLeaveDays({ from: '2027-03-12', to: '2027-03-16', halfDay: true, halfDate: '2027-03-16', leaveType: { include_holidays: 0 }, weekendDays: WEEKEND, holidays: new Set(['2027-03-15']) });
    assert.equal(r.days, 1.5);
  });

  test('a single-day half leave is 0.5 days end to end', () => {
    const c = setup();
    const e = c.emp();
    leave.createAllocation(c.db, c.clock, { employeeId: e.id, leaveTypeId: c.annual.id, fromDate: '2027-01-01', toDate: '2027-12-31', leaves: 5 });
    const { application } = submit(c, e, c.annual, '2027-03-16', '2027-03-16', { halfDay: true, halfDayDate: '2027-03-16' });
    assert.equal(application.total_days, 0.5);
  });
});

describe('leave application to ledger and attendance (12.1, 12.2)', () => {
  test('approval creates one ledger entry and On Leave attendance per leave day; holidays are skipped', () => {
    const c = setup();
    const e = c.emp();
    leave.createAllocation(c.db, c.clock, { employeeId: e.id, leaveTypeId: c.annual.id, fromDate: '2027-01-01', toDate: '2027-12-31', leaves: 18 });
    const { application } = submit(c, e, c.annual, '2027-03-12', '2027-03-16');
    assert.equal(application.total_days, 2);
    approve(c, application.id);
    assert.equal(balance(c, e, c.annual), 16);
    const rows = c.db.prepare('SELECT att_date, status FROM attendance WHERE employee_id = ? ORDER BY att_date').all(e.id);
    assert.deepEqual(rows.map((r) => ({ ...r })), [{ att_date: '2027-03-12', status: 'LV' }, { att_date: '2027-03-16', status: 'LV' }]);
  });

  test('cancelling an approved leave restores the balance and removes its attendance', () => {
    const c = setup();
    const e = c.emp();
    leave.createAllocation(c.db, c.clock, { employeeId: e.id, leaveTypeId: c.annual.id, fromDate: '2027-01-01', toDate: '2027-12-31', leaves: 18 });
    const { application } = submit(c, e, c.annual, '2027-03-12', '2027-03-16');
    approve(c, application.id);
    leave.cancelLeave(c.db, c.clock, application.id);
    assert.equal(balance(c, e, c.annual), 18);
    assert.equal(c.db.prepare('SELECT COUNT(*) n FROM attendance WHERE employee_id = ?').get(e.id).n, 0);
  });

  test('cancelling restores a previously recorded Absent day instead of deleting it', () => {
    const c = setup();
    const e = c.emp();
    leave.createAllocation(c.db, c.clock, { employeeId: e.id, leaveTypeId: c.annual.id, fromDate: '2027-01-01', toDate: '2027-12-31', leaves: 18 });
    att.markAttendance(c.db, c.clock, { employeeId: e.id, date: '2027-03-08', status: 'A' });
    const { application } = submit(c, e, c.annual, '2027-03-08', '2027-03-08');
    approve(c, application.id);
    assert.equal(c.db.prepare('SELECT status FROM attendance WHERE employee_id = ?').get(e.id).status, 'LV');
    leave.cancelLeave(c.db, c.clock, application.id);
    assert.equal(c.db.prepare('SELECT status FROM attendance WHERE employee_id = ?').get(e.id).status, 'A');
  });

  test('leave cannot be submitted over Present or Work From Home days', () => {
    const c = setup();
    const e = c.emp();
    att.markAttendance(c.db, c.clock, { employeeId: e.id, date: '2027-03-09', status: 'P' });
    assert.throws(() => submit(c, e, c.annual, '2027-03-08', '2027-03-09'), /already marked Present/);
    att.markAttendance(c.db, c.clock, { employeeId: e.id, date: '2027-03-08', status: 'TA' });
    assert.throws(() => submit(c, e, c.annual, '2027-03-08', '2027-03-08'), /\(TA\)/);
  });

  test('a half-day leave writes a single HP (half-day leave) record', () => {
    const c = setup();
    const e = c.emp();
    leave.createAllocation(c.db, c.clock, { employeeId: e.id, leaveTypeId: c.annual.id, fromDate: '2027-01-01', toDate: '2027-12-31', leaves: 18 });
    const { application } = submit(c, e, c.annual, '2027-03-16', '2027-03-17', { halfDay: true, halfDayDate: '2027-03-17' });
    approve(c, application.id);
    const row = c.db.prepare('SELECT att_date, status FROM attendance WHERE employee_id = ? AND att_date = ?').get(e.id, '2027-03-17');
    assert.equal(row.status, 'HP');
    assert.equal(balance(c, e, c.annual), 16.5, 'one full day plus one half day = 1.5 days used');
  });

  test('the half-day date must be inside the range', () => {
    const c = setup();
    const e = c.emp();
    assert.throws(() => submit(c, e, c.annual, '2027-03-16', '2027-03-16', { halfDay: true, halfDayDate: '2027-03-20' }), /inside the leave range/);
  });
});

describe('leave validation (12.4, 12.5)', () => {
  test('overlapping applications are rejected', () => {
    const c = setup();
    const e = c.emp();
    submit(c, e, c.annual, '2027-03-16', '2027-03-18');
    assert.throws(() => submit(c, e, c.annual, '2027-03-17', '2027-03-17'), /Overlaps leave application/);
  });

  test('approval is refused when the balance is insufficient, and allowed for LWP types', () => {
    const c = setup();
    const e = c.emp();
    leave.createAllocation(c.db, c.clock, { employeeId: e.id, leaveTypeId: c.annual.id, fromDate: '2027-01-01', toDate: '2027-12-31', leaves: 1 });
    const { application } = submit(c, e, c.annual, '2027-03-16', '2027-03-17');
    assert.throws(() => approve(c, application.id), /Insufficient balance/);
    const lwp = submit(c, e, c.unpaid, '2027-03-22', '2027-03-23');
    approve(c, lwp.application.id);
    assert.equal(balance(c, e, c.unpaid), -2);
  });

  test('block list dates are rejected', () => {
    const c = setup();
    const e = c.emp();
    leave.blockListService.create(c.db, { fromDate: '2027-04-01', toDate: '2027-04-05', reason: 'Audit' });
    assert.throws(() => submit(c, e, c.annual, '2027-04-02', '2027-04-02'), /blocked/);
  });

  test('self-approval is rejected', () => {
    const c = setup();
    const e = c.emp();
    leave.createAllocation(c.db, c.clock, { employeeId: e.id, leaveTypeId: c.annual.id, fromDate: '2027-01-01', toDate: '2027-12-31', leaves: 5 });
    const { application } = submit(c, e, c.annual, '2027-03-16', '2027-03-16');
    assert.throws(() => approve(c, application.id, e.id), /Self-approval is not allowed/);
    assert.throws(() => submit(c, e, c.annual, '2027-03-22', '2027-03-22', { approverId: e.id }), /Self-approval/);
  });

  test('max continuous days and applicable-after days are enforced', () => {
    const c = setup();
    const e = c.emp();
    assert.throws(() => submit(c, e, c.casual, '2027-03-22', '2027-03-26'), /at most 3 continuous days/);
    const newHire = c.emp({ joiningDate: '2027-03-01', firstName: 'New' });
    const probation = leave.leaveTypeService.create(c.db, { nameEn: 'Probation Leave', applicableAfterDays: 30, allowHalfDay: false });
    assert.throws(() => submit(c, newHire, probation, '2027-03-16', '2027-03-16'), /available after 30 days/);
  });

  test('leave cannot start before joining or run past relieving', () => {
    const c = setup();
    const e = c.emp({ joiningDate: '2027-03-01', relievingDate: '2027-03-31', firstName: 'Short' });
    assert.throws(() => submit(c, e, c.annual, '2027-02-20', '2027-02-21'), /before the joining date/);
    assert.throws(() => submit(c, e, c.annual, '2027-03-29', '2027-04-02'), /relieving date/);
  });
});

describe('leave policies and allocation (12.6)', () => {
  test('policy rows are locked after submission; only the name may change', () => {
    const c = setup();
    const p = leave.policyService.create(c.db, c.clock, { name: 'Std', rows: [{ leaveTypeId: c.annual.id, annual: 18 }] });
    leave.policyService.submit(c.db, c.clock, p.id);
    assert.throws(() => leave.policyService.update(c.db, c.clock, p.id, { rows: [{ leaveTypeId: c.annual.id, annual: 20 }] }), /locked after submission/);
    assert.equal(leave.policyService.update(c.db, c.clock, p.id, { name: 'Std 2027' }).name, 'Std 2027');
  });

  test('allocation never exceeds the leave type maximum', () => {
    const c = setup();
    assert.throws(() => leave.policyService.create(c.db, c.clock, { name: 'Too big', rows: [{ leaveTypeId: c.casual.id, annual: 9 }] }), /exceeds the leave type maximum/);
    assert.throws(() => leave.createAllocation(c.db, c.clock, { employeeId: c.emp().id, leaveTypeId: c.casual.id, fromDate: '2027-01-01', toDate: '2027-12-31', leaves: 9 }), /at most 8/);
  });

  test('mid-year joiners are pro-rated in half-day steps', () => {
    const c = setup();
    const e = c.emp({ joiningDate: '2027-07-01', firstName: 'Julia' });
    const p = leave.policyService.create(c.db, c.clock, { name: 'Pro', rows: [{ leaveTypeId: c.annual.id, annual: 18 }] });
    leave.policyService.submit(c.db, c.clock, p.id);
    const r = leave.assignPolicy(c.db, c.clock, { employeeId: e.id, policyId: p.id, fromDate: '2027-01-01', toDate: '2027-12-31' });
    assert.equal(r.plan.prorated, true);
    assert.equal(leave.ledgerBalance(c.db, e.id, c.annual.id), 9);
  });

  test('bulk allocation lists only active, unassigned employees and rerunning creates nothing new', () => {
    const c = setup();
    const p = leave.policyService.create(c.db, c.clock, { name: 'Bulk', rows: [{ leaveTypeId: c.annual.id, annual: 10 }] });
    leave.policyService.submit(c.db, c.clock, p.id);
    const active = c.emp({ firstName: 'Active' });
    const inactive = c.emp({ firstName: 'Inactive', status: 'Inactive' });
    const assigned = c.emp({ firstName: 'Assigned' });
    const future = c.emp({ firstName: 'Future', joiningDate: '2028-02-01' });
    leave.assignPolicy(c.db, c.clock, { employeeId: assigned.id, policyId: p.id, fromDate: '2027-01-01', toDate: '2027-12-31' });
    const f = { mode: 'policy', policyId: p.id, fromDate: '2027-01-01', toDate: '2027-12-31' };
    const preview = leave.bulkPreview(c.db, f);
    const ids = preview.rows.map((r) => r.id);
    assert.ok(ids.includes(active.id));
    assert.ok(!ids.includes(inactive.id));
    assert.ok(!ids.includes(assigned.id));
    assert.ok(!ids.includes(future.id));
    const first = leave.bulkCommit(c.db, c.clock, f);
    assert.equal(first.created, preview.rows.length);
    const second = leave.bulkCommit(c.db, c.clock, f);
    assert.equal(second.created, 0, 'a rerun must not double-assign');
  });

  test('cancelling an assignment reverses the allocation, but not if the balance has been used', () => {
    const c = setup();
    const e = c.emp();
    const p = leave.policyService.create(c.db, c.clock, { name: 'Cancel', rows: [{ leaveTypeId: c.annual.id, annual: 5 }] });
    leave.policyService.submit(c.db, c.clock, p.id);
    const a = leave.assignPolicy(c.db, c.clock, { employeeId: e.id, policyId: p.id, fromDate: '2027-01-01', toDate: '2027-12-31' });
    const { application } = submit(c, e, c.annual, '2027-03-16', '2027-03-16');
    approve(c, application.id);
    assert.throws(() => leave.cancelPolicyAssignment(c.db, c.clock, a.assignmentId), /already been used/);
    leave.cancelLeave(c.db, c.clock, application.id);
    leave.cancelPolicyAssignment(c.db, c.clock, a.assignmentId);
    assert.equal(balance(c, e, c.annual), 0);
  });
});

describe('ledger, transactions and identifiers (12.3, 12.8, 12.9)', () => {
  test('balance equals the sum of the ledger, and running balance matches it', () => {
    const c = setup();
    const e = c.emp();
    leave.createAllocation(c.db, c.clock, { employeeId: e.id, leaveTypeId: c.annual.id, fromDate: '2027-01-01', toDate: '2027-12-31', leaves: 10 });
    const { application } = submit(c, e, c.annual, '2027-03-16', '2027-03-17');
    approve(c, application.id);
    const sum = c.db.prepare('SELECT SUM(leaves) s FROM leave_ledger WHERE employee_id = ?').get(e.id).s;
    assert.equal(sum, 8);
    const last = leave.ledgerRows(c.db, { employeeId: e.id }).find((r) => r.transaction_type === 'application');
    assert.equal(last.running_balance, 8);
    const summary = leave.leaveSummary(c.db, e.id).find((s) => s.leaveTypeId === c.annual.id);
    assert.equal(summary.balance, 8);
    assert.equal(summary.used, 2);
  });

  test('a failure inside a transaction rolls back every write in it', () => {
    const c = setup();
    const e = c.emp();
    assert.throws(() => transaction(c.db, () => {
      leave.createAllocation(c.db, c.clock, { employeeId: e.id, leaveTypeId: c.annual.id, fromDate: '2027-01-01', toDate: '2027-12-31', leaves: 5 });
      throw new Error('boom');
    }), /boom/);
    assert.equal(leave.ledgerBalance(c.db, e.id, c.annual.id), 0);
  });

  test('employee IDs come from the series, and Arabic search ignores diacritics and hamza forms', () => {
    const c = setup();
    const a = c.emp({ firstName: 'Ahmed', fullNameAr: 'أحمد علي' });
    const b = c.emp({ firstName: 'Bo' });
    assert.equal(Number(b.employee_number.slice(4)), Number(a.employee_number.slice(4)) + 1, 'IDs come from one series, in order');
    assert.match(a.employee_number, /^EMP-\d{4}$/);
    assert.equal(peopleService.list(c.db, { q: 'احمد' }).rows[0].id, a.id);
    assert.equal(peopleService.list(c.db, { q: b.employee_number.toLowerCase() }).rows[0].id, b.id);
  });

  test('an employee with records cannot be deleted; the message suggests Inactive', () => {
    const c = setup();
    const e = c.emp();
    att.markAttendance(c.db, c.clock, { employeeId: e.id, date: '2027-03-09', status: 'P' });
    assert.throws(() => peopleService.remove(c.db, e.id), /Set the status to Inactive/);
  });

  test('relieving before joining is rejected', () => {
    const c = setup();
    assert.throws(() => c.emp({ joiningDate: '2027-03-01', relievingDate: '2027-02-01' }), /before joining/);
  });
});

describe('attendance (section 4 and 5)', () => {
  test('one record per employee per day; future dates are blocked; holidays warn until confirmed', () => {
    const c = setup('2027-03-16');
    const e = c.emp();
    att.markAttendance(c.db, c.clock, { employeeId: e.id, date: '2027-03-09', status: 'P' });
    assert.throws(() => att.markAttendance(c.db, c.clock, { employeeId: e.id, date: '2027-03-09', status: 'A' }), /already exists/);
    assert.throws(() => att.markAttendance(c.db, c.clock, { employeeId: e.id, date: '2027-03-20', status: 'P' }), /future date/);
    assert.throws(() => att.markAttendance(c.db, c.clock, { employeeId: e.id, date: '2027-03-15', status: 'P' }), (err) => err.code === 'WARNINGS');
    att.markAttendance(c.db, c.clock, { employeeId: e.id, date: '2027-03-15', status: 'P', confirm: true });
  });

  test('the Attendance Tool groups employees and skips holidays and approved leave with reasons', () => {
    const c = setup();
    const e1 = c.emp({ firstName: 'Alpha' });
    const e2 = c.emp({ firstName: 'Beta' });
    const e3 = c.emp({ firstName: 'Gamma' });
    leave.createAllocation(c.db, c.clock, { employeeId: e3.id, leaveTypeId: c.annual.id, fromDate: '2027-01-01', toDate: '2027-12-31', leaves: 5 });
    const { application } = submit(c, e3, c.annual, '2027-03-08', '2027-03-08');
    approve(c, application.id);
    att.markAttendance(c.db, c.clock, { employeeId: e2.id, date: '2027-03-09', status: 'HA' });
    const t = att.attendanceTool(c.db, c.clock, { date: '2027-03-09' });
    assert.ok(t.noAttendance.some((r) => r.id === e1.id));
    assert.ok(t.marked.some((r) => r.id === e2.id && r.status === 'HA'), 'a half-day record is listed as marked');
    assert.ok(t.noAttendance.some((r) => r.id === e3.id), 'the leave covers 8 March only, so 9 March is unmarked');
    const onLeaveDay = att.attendanceTool(c.db, c.clock, { date: '2027-03-08' });
    assert.ok(onLeaveDay.marked.some((r) => r.id === e3.id && r.status === 'LV'), 'approved leave writes an LV record, so the Tool shows it as marked');
    assert.ok(onLeaveDay.noAttendance.some((r) => r.id === e1.id));
    const holidayTool = att.attendanceTool(c.db, c.clock, { date: '2027-03-15' });
    assert.ok(holidayTool.skipped.every((r) => r.reason === 'Holiday' || r.reason === 'Weekly off' || /leave/.test(r.reason) || r.reason.startsWith('Status') || r.reason.startsWith('Outside')));
    assert.ok(holidayTool.noAttendance.length === 0);
  });

  test('bulk marking skips employees with a reason and never overwrites an existing record', () => {
    const c = setup();
    const e1 = c.emp({ firstName: 'Delta' });
    const e2 = c.emp({ firstName: 'Epsilon' });
    att.markAttendance(c.db, c.clock, { employeeId: e2.id, date: '2027-03-09', status: 'HA' });
    const r = att.markBulk(c.db, c.clock, { date: '2027-03-09', employeeIds: [e1.id, e2.id], status: 'P' });
    assert.equal(r.created.length, 1);
    assert.equal(r.created[0].employeeId, e1.id);
    assert.equal(r.skipped.length, 1);
    const again = att.markBulk(c.db, c.clock, { date: '2027-03-09', employeeIds: [e2.id], status: 'HP' });
    assert.equal(again.created.length, 0);
    assert.equal(again.skipped[0].reason, 'Already marked');
    const row = c.db.prepare('SELECT status FROM attendance WHERE employee_id = ?').get(e2.id);
    assert.equal(row.status, 'HA');
  });

  test('the monthly sheet codes match the stored records, and counts add up', () => {
    const c = setup();
    const e = c.emp({ firstName: 'Zeta' });
    leave.createAllocation(c.db, c.clock, { employeeId: e.id, leaveTypeId: c.annual.id, fromDate: '2027-01-01', toDate: '2027-12-31', leaves: 5 });
    att.markAttendance(c.db, c.clock, { employeeId: e.id, date: '2027-03-08', status: 'P' });
    att.markAttendance(c.db, c.clock, { employeeId: e.id, date: '2027-03-09', status: 'A' });
    const { application } = submit(c, e, c.annual, '2027-03-02', '2027-03-03');
    approve(c, application.id);
    const sheet = monthlySheet(c.db, c.clock, { month: '2027-03', employeeId: e.id });
    const row = sheet.rows[0];
    const code = (d) => row.cells.find((x) => x.date === d).code;
    assert.equal(code('2027-03-08'), 'P');
    assert.equal(code('2027-03-09'), 'A');
    assert.equal(code('2027-03-02'), 'LV');
    assert.equal(code('2027-03-13'), 'WO');
    assert.equal(code('2027-03-15'), 'H');
    assert.equal(code('2027-03-10'), '-', 'today, unmarked');
    assert.equal(code('2027-03-11'), '', 'future days stay blank');
    assert.equal(sheet.totals.P, 1);
    assert.equal(sheet.totals.A, 1);
    assert.equal(sheet.totals.LV, 2);
    assert.equal(sheet.totals.H, 1);
  });
});
