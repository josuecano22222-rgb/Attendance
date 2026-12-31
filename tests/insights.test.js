import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { setup } from './helpers.js';
import { insights } from '../src/services/reports.js';
import * as leave from '../src/services/leave.js';
import { leavePatternService } from '../src/services/leavesettings.js';
import { createServer } from '../src/server.js';

/** Inserts an attendance row directly (bypasses the 31-day backdate limit). */
const seedAtt = (db, employeeId, date, status = 'P') => {
  const now = new Date().toISOString();
  db.prepare("INSERT INTO attendance (employee_id, att_date, status, source, created_at, updated_at) VALUES (?, ?, ?, 'Manual', ?, ?)").run(employeeId, date, status, now, now);
};

describe('insights: structure and KPIs', () => {
  test('empty history yields well-formed zeroed series', () => {
    const { db, clock, emp } = setup();
    emp();
    const out = insights(db, clock);
    assert.equal(out.today, '2027-03-10');
    assert.equal(out.days14.length, 14);
    assert.equal(out.trend12w.length, 12);
    assert.deepEqual(out.mix30, { present: 0, absent: 0, half: 0, leave: 0, other: 0 });
    assert.equal(out.kpis.activeEmployees, 2);
    assert.equal(out.kpis.presentToday, 0);
    assert.deepEqual(out.topAbsence, []);
    // 2027-03-06/07 are Sat/Sun under the default weekly_off [0,6]
    const sat = out.days14.find((d) => d.date === '2027-03-06');
    assert.equal(sat.weekend, true);
    const mon = out.days14.find((d) => d.date === '2027-03-08');
    assert.equal(mon.weekend, false);
    assert.equal(mon.expected, 2);
  });

  test('mix, days14 and top absentees reflect seeded attendance', () => {
    const { db, clock, emp } = setup();
    const e = emp({ title: 'Dr' });
    seedAtt(db, e.id, '2027-03-10', 'P');
    seedAtt(db, e.id, '2027-03-09', 'TA');
    seedAtt(db, e.id, '2027-03-08', 'LV');
    seedAtt(db, e.id, '2027-03-05', 'A');
    seedAtt(db, e.id, '2027-03-04', 'A');
    seedAtt(db, e.id, '2027-03-03', 'HA');
    seedAtt(db, e.id, '2027-02-01', 'P'); // inside 30d window (from 2027-02-09? no: 2027-02-01 is outside)
    const out = insights(db, clock);
    assert.deepEqual(out.mix30, { present: 2, absent: 2, half: 1, leave: 1, other: 0 });
    const today = out.days14.at(-1);
    assert.equal(today.present, 1);
    assert.equal(today.absent, 0);
    assert.equal(out.topAbsence.length, 1);
    assert.equal(out.topAbsence[0].id, e.id);
    assert.equal(out.topAbsence[0].days, 2);
    assert.equal(out.topAbsence[0].title, 'Dr');
    // department rate: present 2 of (2 present + 2 absent) marked = 50%
    const dept = out.deptRates.find((d) => d.employees === 2);
    assert.equal(dept.present, 2);
    assert.equal(dept.absent, 2);
    assert.equal(dept.rate, 50);
  });
});

describe('insights: leave types and planned leave', () => {
  test('granted, used and pending per leave type', () => {
    const { db, clock, annual, emp } = setup();
    const e = emp();
    leave.createAllocation(db, clock, { employeeId: e.id, leaveTypeId: annual.id, fromDate: '2027-01-01', toDate: '2027-12-31', leaves: 20 });
    const { application } = leave.submitLeave(db, clock, { employeeId: e.id, leaveTypeId: annual.id, fromDate: '2027-03-15', toDate: '2027-03-16', reason: 'x' });
    let t = insights(db, clock).leaveTypes.find((x) => x.id === annual.id);
    assert.equal(t.granted, 20);
    assert.equal(t.used, 0);
    assert.equal(t.pending, 2);
    leave.approveLeave(db, clock, application.id, { approverId: application.approver_id });
    t = insights(db, clock).leaveTypes.find((x) => x.id === annual.id);
    assert.equal(t.used, 2);
    assert.equal(t.pending, 0);
  });

  test('plannedNext7 counts pattern occurrences in the coming week only', () => {
    const { db, clock, casual, emp } = setup();
    const e = emp();
    leavePatternService.create(db, clock, e.id, { leaveTypeId: casual.id, kind: 'yearly_range', month: 3, startDay: 12, durationDays: 2 });
    leavePatternService.create(db, clock, e.id, { leaveTypeId: casual.id, kind: 'yearly_range', month: 3, startDay: 25, durationDays: 4 });
    assert.equal(insights(db, clock).kpis.plannedNext7, 2);
  });

  test('absence trend excludes company weekends from the denominator', () => {
    const { db, clock, emp } = setup();
    const e = emp();
    seedAtt(db, e.id, '2027-03-09', 'A');
    seedAtt(db, e.id, '2027-03-10', 'A');
    const last = insights(db, clock).trend12w.at(-1);
    // 7-day window ending 2027-03-10 contains Sat 03-06 + Sun 03-07 => 5 weekdays x 2 actives
    assert.equal(last.expected, 10);
    assert.equal(last.absent, 2);
    assert.equal(last.rate, 20);
  });
});

describe('insights: HTTP', () => {
  test('GET /api/reports/insights returns the aggregate shape', async () => {
    const { server, attendanceToken } = createServer({ dbFile: ':memory:' });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${server.address().port}`;
    try {
      const res = await fetch(base + '/api/reports/insights', { headers: { 'X-Attendance-Token': attendanceToken } });
      assert.equal(res.status, 200);
      const json = await res.json();
      assert.equal(json.days14.length, 14);
      assert.equal(json.trend12w.length, 12);
      assert.ok('mix30' in json && 'leaveTypes' in json && 'deptRates' in json);
    } finally {
      server.close();
    }
  });
});
