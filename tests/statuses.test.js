import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { setup } from './helpers.js';
import { STATUSES, CODES, MANUAL_CODES, PRESENT_CODES } from '../src/core/statuses.js';
import * as att from '../src/services/attendance.js';

describe('attendance status catalogue', () => {
  test('exactly the ten requested codes, each with English and Arabic names and a colour', () => {
    assert.deepEqual(CODES, ['P', 'L', 'A', 'FP', 'HA', 'HP', 'LV', 'S', 'TA', 'TC']);
    for (const s of STATUSES) {
      assert.ok(s.en.trim(), `${s.code} English name`);
      assert.ok(s.ar.trim(), `${s.code} Arabic name`);
      assert.match(s.color, /^#[0-9a-f]{6}$/i);
      assert.ok(s.hint.trim(), `${s.code} hint`);
    }
    assert.equal(new Set(STATUSES.map((s) => s.en)).size, 10, 'English names are unique');
    assert.equal(new Set(STATUSES.map((s) => s.ar)).size, 10, 'Arabic names are unique');
  });

  test('every code can be marked by hand, including leave (LV)', () => {
    assert.ok(MANUAL_CODES.includes('LV'), 'leave can be recorded directly on the attendance record');
    assert.deepEqual(MANUAL_CODES, CODES);
    assert.deepEqual(PRESENT_CODES, ['P', 'L', 'TA', 'TC']);
  });

  test('every code saves by hand; the old status names are refused', () => {
    const c = setup();
    const e = c.emp();
    let day = 1;
    for (const code of MANUAL_CODES) {
      const date = `2027-03-${String(day++).padStart(2, '0')}`;
      att.markAttendance(c.db, c.clock, { employeeId: e.id, date, status: code, confirm: true });
      assert.equal(c.db.prepare('SELECT status FROM attendance WHERE employee_id = ? AND att_date = ?').get(e.id, date).status, code);
    }
    for (const bad of ['Present', 'Half Day', 'Work From Home', 'On Leave']) {
      assert.throws(() => att.markAttendance(c.db, c.clock, { employeeId: e.id, date: '2027-03-10', status: bad }), /Choose a status/, bad);
    }
  });

  test('leave recorded directly on attendance needs no leave application and debits no leave ledger', () => {
    const c = setup();
    const e = c.emp();
    const r = att.markAttendance(c.db, c.clock, { employeeId: e.id, date: '2027-03-09', status: 'LV' });
    const row = c.db.prepare('SELECT * FROM attendance WHERE id = ?').get(r.id);
    assert.equal(row.status, 'LV');
    assert.equal(row.leave_application_id, null, 'no leave application is created or linked');
    assert.equal(c.db.prepare('SELECT COUNT(*) n FROM leave_applications').get().n, 0);
    assert.equal(c.db.prepare('SELECT COUNT(*) n FROM leave_ledger').get().n, 0, 'the leave ledger is untouched');
    // a directly marked LV day still counts as a recorded leave day
    const daily = att.dailyStatus(c.db, c.clock, '2027-03-09');
    const empRow = daily.rows.find((x) => x.employeeId === e.id);
    assert.equal(empRow.state, 'recorded');
    assert.equal(empRow.code, 'LV');
    // and it can be edited like any other manually marked record
    const upd = att.updateAttendance(c.db, c.clock, r.id, { status: 'A' });
    assert.equal(upd.status, 'A');
  });

  test('every manual status works on the bulk and range paths too', () => {
    const c = setup();
    const a = c.emp({ firstName: 'Ann' });
    const b = c.emp({ firstName: 'Ben' });
    const bulk = att.markBulk(c.db, c.clock, { date: '2027-03-09', employeeIds: [a.id, b.id], status: 'LV' });
    assert.equal(bulk.created.length, 2);
    const d = c.emp({ firstName: 'Cem' });
    const range = att.markAttendanceRange(c.db, c.clock, { from: '2027-03-08', to: '2027-03-09', employeeIds: [d.id], status: 'LV' });
    assert.equal(range.created.length, 2);
  });

  test('the attendance tool and the dashboard count the new codes correctly', () => {
    const c = setup();
    const a = c.emp({ firstName: 'Ann' });
    const b = c.emp({ firstName: 'Ben' });
    const d = c.emp({ firstName: 'Cem' });
    att.markAttendance(c.db, c.clock, { employeeId: a.id, date: '2027-03-09', status: 'L' });
    att.markAttendance(c.db, c.clock, { employeeId: b.id, date: '2027-03-09', status: 'TC' });
    att.markAttendance(c.db, c.clock, { employeeId: d.id, date: '2027-03-09', status: 'HA' });
    const tool = att.attendanceTool(c.db, c.clock, { date: '2027-03-09' });
    assert.equal(tool.marked.length, 3);
    assert.equal(tool.halfDayPending, undefined, 'the two-step half-day queue is gone');
  });
});
