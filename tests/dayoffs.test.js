import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { setup } from './helpers.js';
import { addDays, dateRange, weekday } from '../src/core/dates.js';
import {
  normalizeRule, ruleMatches, matchingRule, listRules, previewRange, detectPatterns, employeeDayOffs,
} from '../src/services/dayoffs.js';
import { dayOffService } from '../src/services/dayoffs.js';
import * as att from '../src/services/attendance.js';
import * as leave from '../src/services/leave.js';
import { monthlySheet } from '../src/services/reports.js';
import { createServer } from '../src/server.js';

/** Seeds historical attendance directly (the 31-day backdate limit blocks service backfills). */
const seedAtt = (db, employeeId, date, status = 'P') => {
  const now = new Date().toISOString();
  db.prepare("INSERT INTO attendance (employee_id, att_date, status, source, created_at, updated_at) VALUES (?, ?, ?, 'Manual', ?, ?)").run(employeeId, date, status, now, now);
};

/** First date >= from with the given weekday (0=Sun). */
const nextWeekday = (from, wd) => {
  let d = from;
  while (weekday(d) !== wd) d = addDays(d, 1);
  return d;
};

describe('recurring day-offs: rule validation', () => {
  test('bad patterns are rejected with clear messages', () => {
    assert.throws(() => normalizeRule({ kind: 'bogus', weekday: 5 }), /day-off pattern/);
    assert.throws(() => normalizeRule({ kind: 'weekly', weekday: 7 }), /weekday/);
    assert.throws(() => normalizeRule({ kind: 'interval', weekday: 5, intervalWeeks: 1, anchorDate: '2027-03-05' }), /between 2 and 12/);
    // 2027-03-05 is a Friday; anchoring a Monday series on it must fail
    assert.throws(() => normalizeRule({ kind: 'interval', weekday: 1, intervalWeeks: 2, anchorDate: '2027-03-05' }), /must fall on the chosen weekday/);
    assert.throws(() => normalizeRule({ kind: 'nth', weekday: 1, nth: 5 }), /1st, 2nd, 3rd, 4th or last/);
    assert.throws(() => normalizeRule({ kind: 'weekly', weekday: 5, validFrom: '2027-04-01', validUntil: '2027-03-01' }), /cannot be before/);
  });
});

describe('recurring day-offs: matching', () => {
  test('weekly, every-N-weeks and monthly nth patterns match the right dates', () => {
    const fri = nextWeekday('2027-03-01', 5); // a Friday
    assert.ok(ruleMatches({ kind: 'weekly', weekday: 5 }, fri));
    assert.ok(!ruleMatches({ kind: 'weekly', weekday: 5 }, addDays(fri, 1)));

    const sat = nextWeekday('2027-03-01', 6);
    const every2 = { kind: 'interval', weekday: 6, interval_weeks: 2, anchor_date: sat };
    assert.ok(ruleMatches(every2, sat));
    assert.ok(!ruleMatches(every2, addDays(sat, 7)));
    assert.ok(ruleMatches(every2, addDays(sat, 14)));
    assert.ok(!ruleMatches(every2, addDays(sat, -7)), 'before the anchor never matches');

    const lastMon = { kind: 'nth', weekday: 1, nth: -1 };
    const mar29 = '2027-03-29';
    assert.equal(weekday(mar29), 1);
    assert.ok(ruleMatches(lastMon, mar29), 'last Monday of March');
    assert.ok(!ruleMatches(lastMon, '2027-03-22'), 'fourth Monday is not the last when a fifth exists');
    assert.ok(ruleMatches({ kind: 'nth', weekday: 1, nth: 2 }, '2027-03-08'), 'second Monday');

    const windowed = { kind: 'weekly', weekday: 5, valid_from: '2027-03-10', valid_until: '2027-03-20' };
    assert.ok(!ruleMatches(windowed, fri), 'before valid_from');
    assert.ok(ruleMatches(windowed, addDays(fri, 7)), 'inside the window');
    assert.ok(!ruleMatches(windowed, addDays(fri, 21)), 'after valid_until');
  });
});

describe('recurring day-offs: integrated behaviour', () => {
  test('marking on a day-off warns like a weekly off; the Tool skips with its own reason', () => {
    const c = setup('2027-03-12'); // Friday
    const e = c.emp();
    dayOffService.create(c.db, e.id, { kind: 'weekly', weekday: 5 });
    assert.throws(
      () => att.markAttendance(c.db, c.clock, { employeeId: e.id, date: '2027-03-12', status: 'P' }),
      (err) => err.code === 'WARNINGS' && /recurring day off/.test(err.details[0]),
    );
    const tool = att.attendanceTool(c.db, c.clock, { date: '2027-03-12' });
    assert.ok(tool.skipped.some((r) => r.id === e.id && r.reason === 'Employee day off'), 'tool explains the skip professionaly');
    assert.ok(!tool.noAttendance.some((r) => r.id === e.id), 'not listed as unmarked');
  });

  test('daily status, missing alerts and day counts honour the rule', () => {
    const c = setup('2027-03-12');
    const e = c.emp();
    dayOffService.create(c.db, e.id, { kind: 'weekly', weekday: 5 });
    const d = att.dailyStatus(c.db, c.clock, '2027-03-12');
    const row = d.rows.find((r) => r.employeeId === e.id);
    assert.equal(row.state, 'off');
    assert.equal(row.dayOff, true);
    assert.equal(d.summary.missing, d.rows.filter((r) => r.state === 'missing').length);
    const alerts = att.sendMissingAlerts(c.db, c.clock, '2027-03-12');
    assert.ok(!alerts.notified.includes(e.id), 'no missing-record alert on a day off');

    const counts = att.presentDayCounts(c.db, c.clock, e.id, { from: '2027-03-08', to: '2027-03-12' });
    const plain = att.presentDayCounts(c.db, c.clock, c.mgr.id, { from: '2027-03-08', to: '2027-03-12' });
    assert.equal(counts.workingDays, plain.workingDays - 1, 'Friday excluded from working days');
    assert.equal(counts.missingDays, plain.missingDays - 1, 'Friday not counted missing');
  });

  test('the monthly sheet codes the day off as WO', () => {
    const c = setup('2027-03-31');
    const e = c.emp();
    dayOffService.create(c.db, e.id, { kind: 'weekly', weekday: 5 });
    const sheet = monthlySheet(c.db, c.clock, { month: '2027-03' });
    const row = sheet.rows.find((r) => r.id === e.id);
    const fridays = row.cells.filter((cell) => weekday(cell.date) === 5);
    assert.ok(fridays.length >= 4 && fridays.every((cell) => cell.code === 'WO'));
  });

  test('leave counting excludes the employee’s recurring day off', () => {
    const c = setup('2027-03-01');
    const e = c.emp();
    dayOffService.create(c.db, e.id, { kind: 'weekly', weekday: 5 });
    leave.createAllocation(c.db, c.clock, { employeeId: e.id, leaveTypeId: c.annual.id, fromDate: '2027-01-01', toDate: '2027-12-31', leaves: 10 });
    // Mon 2027-03-08 .. Fri 2027-03-12: Friday is the employee’s day off → 4 leave days
    const { application } = leave.submitLeave(c.db, c.clock, {
      employeeId: e.id, leaveTypeId: c.annual.id, fromDate: '2027-03-08', toDate: '2027-03-12', approverId: c.mgr.id,
    });
    assert.equal(application.total_days, 4);

    const half = leave.validateApplication(c.db, c.clock, {
      employeeId: e.id, leaveTypeId: c.annual.id, fromDate: '2027-03-08', toDate: '2027-03-12',
      halfDay: true, halfDayDate: '2027-03-12', approverId: c.mgr.id,
    }, 'submit');
    assert.ok(half.errors.some((x) => /recurring day off/.test(x)), half.errors.join('; '));
  });

  test('preview lists upcoming pattern dates and flags conflicts with recorded attendance', () => {
    const c = setup('2027-03-31');
    const e = c.emp();
    dayOffService.create(c.db, e.id, { kind: 'weekly', weekday: 5, validFrom: '2027-03-01' });
    att.markAttendance(c.db, c.clock, { employeeId: e.id, date: '2027-03-12', status: 'P', confirm: true });
    const prev = previewRange(c.db, e.id, '2027-03-01', '2027-03-31');
    assert.deepEqual(prev.dates, ['2027-03-05', '2027-03-12', '2027-03-19', '2027-03-26']);
    assert.deepEqual(prev.conflicts, ['2027-03-12']);
  });
});

describe('recurring day-offs: smart detection', () => {
  test('a weekday consistently left unmarked is suggested as a weekly day off', () => {
    const c = setup('2027-03-10');
    const e = c.emp({ joiningDate: '2026-01-05' });
    // Present every Mon-Thu for 10 weeks; Fridays always left blank.
    for (const d of dateRange('2026-12-21', '2027-03-09')) {
      if ([1, 2, 3, 4].includes(weekday(d))) seedAtt(c.db, e.id, d);
    }
    const suggestions = detectPatterns(c.db, e.id, c.clock);
    const fri = suggestions.find((s) => s.kind === 'weekly' && s.weekday === 5);
    assert.ok(fri, JSON.stringify(suggestions));
    assert.ok(fri.confidence >= 75 && fri.unmarked >= 8);
  });

  test('an every-other-week rhythm is suggested as an interval series', () => {
    const c = setup('2027-03-10');
    const e = c.emp({ joiningDate: '2026-01-05' });
    const mondays = dateRange('2026-12-16', '2027-03-09').filter((d) => weekday(d) === 1);
    mondays.forEach((d, i) => {
      if (i % 2 === 0) seedAtt(c.db, e.id, d);
    });
    // other working days marked present so only the Monday rhythm stands out
    for (const d of dateRange('2026-12-16', '2027-03-09')) {
      if ([2, 3, 4, 5].includes(weekday(d))) seedAtt(c.db, e.id, d);
    }
    const suggestions = detectPatterns(c.db, e.id, c.clock);
    const mono = suggestions.find((s) => s.kind === 'interval' && s.weekday === 1);
    assert.ok(mono, JSON.stringify(suggestions));
    assert.equal(mono.intervalWeeks, 2);
  });

  test('an employee with records on a weekday gets no suggestion for it', () => {
    const c = setup('2027-03-10');
    const e = c.emp({ joiningDate: '2026-01-05' });
    for (const d of dateRange('2026-12-16', '2027-03-09')) {
      if (weekday(d) === 5) seedAtt(c.db, e.id, d);
    }
    const suggestions = detectPatterns(c.db, e.id, c.clock);
    assert.ok(!suggestions.some((s) => s.weekday === 5));
  });

  test('employeeDayOffs bundles rules and suggestions for the profile tab', () => {
    const c = setup('2027-03-10');
    const e = c.emp();
    dayOffService.create(c.db, e.id, { kind: 'nth', weekday: 1, nth: -1 });
    const data = employeeDayOffs(c.db, c.clock, e.id);
    assert.equal(data.rules.length, 1);
    assert.equal(data.rules[0].nth, -1);
    assert.ok(Array.isArray(data.suggestions));
  });
});

describe('recurring day-offs: HTTP CRUD', () => {
  test('create, list, preview and delete through the API', async () => {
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
      return { status: res.status, json: text ? JSON.parse(text) : null };
    };
    try {
      const emp = (await req('POST', '/api/employees', { firstName: 'Sara', lastName: 'Ali', joiningDate: '2026-01-05' })).json;
      const created = await req('POST', `/api/employees/${emp.id}/day-offs`, { kind: 'weekly', weekday: 5 });
      assert.equal(created.status, 200);
      assert.equal(created.json.kind, 'weekly');
      const list = await req('GET', `/api/employees/${emp.id}/day-offs`);
      assert.equal(list.json.rules.length, 1);
      const prev = await req('GET', `/api/employees/${emp.id}/day-offs/preview?from=2027-03-01&to=2027-03-31`);
      assert.deepEqual(prev.json.dates, ['2027-03-05', '2027-03-12', '2027-03-19', '2027-03-26']);
      const badRule = await req('POST', `/api/employees/${emp.id}/day-offs`, { kind: 'weekly', workingDay: 9 });
      assert.equal(badRule.status, 400);
      assert.equal((await req('DELETE', `/api/employees/${emp.id}/day-offs/${created.json.id}`)).status, 200);
      assert.equal((await req('GET', `/api/employees/${emp.id}/day-offs`)).json.rules.length, 0);
      assert.equal(listRules.length >= 0, true);
    } finally {
      server.close();
    }
  });
});
