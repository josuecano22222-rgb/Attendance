import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { setup } from './helpers.js';
import * as leave from '../src/services/leave.js';
import * as att from '../src/services/attendance.js';
import { createServer } from '../src/server.js';

const mark = (c, e, date, status) => att.markAttendance(c.db, c.clock, { employeeId: e.id, date, status, confirm: true });

describe('daily attendance tracking', () => {
  test('daily status: recorded, weekly off and missing are distinguished', () => {
    const c = setup('2027-03-16'); // Tuesday
    const e1 = c.emp({ firstName: 'Present' });
    const e2 = c.emp({ firstName: 'Missing' });
    mark(c, e1, '2027-03-16', 'P');
    mark(c, e1, '2027-03-15', 'L');

    const d = att.dailyStatus(c.db, c.clock, '2027-03-16');
    assert.equal(d.weeklyOff, false);
    const byId = Object.fromEntries(d.rows.map((r) => [r.employeeId, r]));
    assert.equal(byId[e1.id].state, 'recorded');
    assert.equal(byId[e1.id].code, 'P');
    assert.equal(byId[e1.id].presentThisMonth, 2, 'P + L both count as present this month');
    assert.equal(byId[e2.id].state, 'missing');
    assert.equal(byId[e2.id].code, null);
    assert.deepEqual(d.summary, { active: 3, recorded: 1, present: 1, off: 0, before: 0, missing: 2 });

    const sat = att.dailyStatus(c.db, c.clock, '2027-03-13');
    assert.equal(sat.weeklyOff, true);
    assert.ok(sat.rows.every((r) => r.state === 'off'));
    assert.equal(sat.summary.missing, 0);
  });

  test('missing-record alerts notify once per employee and date, never for weekly offs or the future', () => {
    const c = setup('2027-03-16');
    const e1 = c.emp({ firstName: 'Marked' });
    const e2 = c.emp({ firstName: 'Unmarked' });
    mark(c, e1, '2027-03-16', 'P');

    const first = att.sendMissingAlerts(c.db, c.clock, '2027-03-16');
    assert.ok(first.notified.includes(e2.id));
    assert.ok(first.notified.includes(c.mgr.id));
    assert.ok(!first.notified.includes(e1.id), 'employees with a record get no alert');

    const second = att.sendMissingAlerts(c.db, c.clock, '2027-03-16');
    assert.deepEqual(second.notified, [], 're-running the alerts does not duplicate them');
    assert.ok(second.already.includes(e2.id));

    const notes = c.db.prepare("SELECT COUNT(*) n FROM notifications WHERE employee_id = ? AND link = 'missing-attendance:2027-03-16'").get(e2.id).n;
    assert.equal(notes, 1);

    assert.deepEqual(att.sendMissingAlerts(c.db, c.clock, '2027-03-13'), { date: '2027-03-13', notified: [], already: [], missing: 0 });
    assert.throws(() => att.sendMissingAlerts(c.db, c.clock, '2027-03-17'), /today or earlier/);
  });

  test('employees with no leave recorded this year are identified', () => {
    const c = setup('2027-03-16');
    const e1 = c.emp({ firstName: 'TakesLeave' });
    const e2 = c.emp({ firstName: 'NeverLeave' });
    leave.createAllocation(c.db, c.clock, { employeeId: e1.id, leaveTypeId: c.annual.id, fromDate: '2027-01-01', toDate: '2027-12-31', leaves: 5 });
    const { application } = leave.submitLeave(c.db, c.clock, {
      employeeId: e1.id, leaveTypeId: c.annual.id, fromDate: '2027-03-16', toDate: '2027-03-16', approverId: c.mgr.id,
    });
    leave.approveLeave(c.db, c.clock, application.id, { approverId: c.mgr.id });

    const d = att.dailyStatus(c.db, c.clock, '2027-03-16');
    const ids = d.noLeaveThisYear.map((r) => r.employeeId);
    assert.ok(!ids.includes(e1.id), 'an LV day counts as recorded leave');
    assert.ok(ids.includes(e2.id));
    assert.ok(ids.includes(c.mgr.id));
  });

  test('present-days counter: present total, per-code counts and missing working days', () => {
    const c = setup('2027-03-16');
    const e = c.emp();
    mark(c, e, '2027-03-08', 'P'); // Mon
    mark(c, e, '2027-03-09', 'L'); // Tue
    mark(c, e, '2027-03-10', 'A'); // Wed
    mark(c, e, '2027-03-12', 'TA'); // Fri (Thu 11th left unmarked)

    const r = att.presentDayCounts(c.db, c.clock, e.id, { from: '2027-03-08', to: '2027-03-12' });
    assert.equal(r.present, 3, 'P, L and TA count as present');
    assert.equal(r.workingDays, 5);
    assert.equal(r.missingDays, 1, 'Thursday 11th has no record');
    assert.equal(r.recorded, 4);
    assert.deepEqual(
      Object.fromEntries(Object.entries(r.byCode).filter(([, n]) => n > 0)),
      { P: 1, L: 1, A: 1, TA: 1 },
    );

    // Year-to-date default: present is still 3, missing counts every unmarked working day.
    const ytd = att.presentDayCounts(c.db, c.clock, e.id, {});
    assert.equal(ytd.present, 3);
    assert.equal(ytd.from, '2027-01-01');
    assert.equal(ytd.to, '2027-03-16');
    assert.ok(ytd.missingDays > 0);
    assert.equal(ytd.workingDays, ytd.missingDays + 4, 'every working day is either recorded or missing');

    assert.throws(() => att.presentDayCounts(c.db, c.clock, e.id, { from: '2027-03-12', to: '2027-03-08' }), /from date/);
    assert.throws(() => att.presentDayCounts(c.db, c.clock, 99999, {}), /not found/);
  });

  test('HTTP: daily status, missing alerts and the profile attendance summary', async () => {
    const { server, attendanceToken } = createServer({ dbFile: ':memory:' });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${server.address().port}`;
    const req = async (method, path, body) => {
      const res = await fetch(base + path, {
        method,
        headers: body ? { 'Content-Type': 'application/json', 'X-Attendance-Token': attendanceToken } : (method === 'GET' ? {} : { 'X-Attendance-Token': attendanceToken, 'Content-Type': 'application/json' }),
        body: body ? JSON.stringify(body) : undefined,
      });
      const text = await res.text();
      return { status: res.status, json: text ? JSON.parse(text) : null };
    };
    try {
      const dept = (await req('POST', '/api/departments', { nameEn: 'Ops' })).json;
      const emp = (await req('POST', '/api/employees', { firstName: 'Http', lastName: 'Worker', departmentId: dept.id, joiningDate: '2025-01-01' })).json;
      const { today } = (await req('GET', '/api/meta')).json;

      const daily = await req('GET', '/api/attendance/daily?date=2027-03-16');
      assert.equal(daily.status, 200);
      assert.ok(daily.json.rows.some((r) => r.employeeId === emp.id && r.state === 'missing'));

      assert.equal((await req('POST', '/api/attendance/missing-alerts', {})).status, 400);
      const sent = await req('POST', '/api/attendance/missing-alerts', { date: today });
      assert.equal(sent.status, 200);
      assert.ok(sent.json.notified.includes(emp.id), 'today\'s missing record alerts the employee');

      const marked = await req('POST', '/api/attendance', { employeeId: emp.id, date: today, status: 'P', confirm: true });
      assert.equal(marked.status, 200);

      const profile = await req('GET', `/api/employees/${emp.id}/profile`);
      assert.equal(profile.status, 200);
      assert.ok(profile.json.attendanceSummary.present >= 1, 'profile carries the present-days counter');
      assert.equal(profile.json.attendanceSummary.byCode.P, 1);
    } finally {
      server.close();
    }
  });
});
