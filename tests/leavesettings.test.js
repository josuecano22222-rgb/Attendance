import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { setup } from './helpers.js';
import { weekday } from '../src/core/dates.js';
import {
  normalizeEntitlement, normalizePattern, entitlementYearAmount, entitlementBreakdown,
  upsertEntitlement, removeEntitlement, listEntitlements, ensureYearAllocations,
  patternOccurrences, patternLabel, leavePatternService, listPatterns, previewPlannedLeave,
  scanCompCredits, listCompCredits, removeCompCredit, compCreditDays,
  detectPlannedSuggestions, employeeLeaveSettings, companyYearBounds, yearOfDate,
} from '../src/services/leavesettings.js';
import { dayOffService } from '../src/services/dayoffs.js';
import * as leave from '../src/services/leave.js';
import { createServer } from '../src/server.js';

/** Inserts an attendance row directly (bypasses the 31-day backdate limit). */
const seedAtt = (db, employeeId, date, status = 'P') => {
  const now = new Date().toISOString();
  db.prepare("INSERT INTO attendance (employee_id, att_date, status, source, created_at, updated_at) VALUES (?, ?, ?, 'Manual', ?, ?)").run(employeeId, date, status, now, now);
};

/** Approves a real leave through the service stack (needs allocation + approver). */
const approveLeave = (db, clock, employeeId, leaveTypeId, fromDate, toDate) => {
  const { application } = leave.submitLeave(db, clock, { employeeId, leaveTypeId, fromDate, toDate, reason: 'test' });
  return leave.approveLeave(db, clock, application.id, { approverId: application.approver_id });
};

describe('leave settings: entitlement validation', () => {
  test('bad rules are rejected with clear messages', () => {
    assert.throws(() => normalizeEntitlement({ daysPerYear: -1 }), /annual days/);
    assert.throws(() => normalizeEntitlement({ daysPerYear: 366 }), /cannot exceed 365/);
    assert.throws(() => normalizeEntitlement({ daysPerYear: 10, accrualMode: 'weekly' }), /upfront or monthly/);
    assert.throws(() => normalizeEntitlement({ daysPerYear: 10, carryoverDays: -2 }), /Carry-over/);
    assert.throws(() => normalizeEntitlement({ daysPerYear: 10, validFrom: '2027-04-01', validUntil: '2027-03-01' }), /cannot be before/);
    assert.throws(() => normalizePattern({ kind: 'bogus' }), /Choose a pattern/);
    assert.throws(() => normalizePattern({ kind: 'yearly_range', month: 13, startDay: 1 }), /month/);
    assert.throws(() => normalizePattern({ kind: 'yearly_range', month: 8, startDay: 32 }), /start day/);
    assert.throws(() => normalizePattern({ kind: 'nth_yearly', month: 8, nth: 9, weekday: 1 }), /occurrence/);
    assert.throws(() => normalizePattern({ kind: 'every_months', intervalMonths: 0, anchorDate: '2027-01-01' }), /1–12 months/);
    assert.throws(() => normalizePattern({ kind: 'every_months', intervalMonths: 2 }), /first occurrence/);
    assert.throws(() => normalizePattern({ kind: 'yearly_range', month: 8, startDay: 1, durationDays: 31 }), /1–30 days/);
  });
});

describe('leave settings: entitlements credit real ledger balances', () => {
  test('upfront rule creates current + next year allocations; re-saving is idempotent', () => {
    const { db, clock, annual, emp } = setup();
    const e = emp();
    const row = upsertEntitlement(db, clock, e.id, annual.id, { daysPerYear: 24, accrualMode: 'upfront', carryoverDays: 5 });
    assert.equal(row.days_per_year, 24);
    assert.equal(row.carryover_days, 5);
    const summary = leave.leaveSummary(db, e.id).find((t) => t.leaveTypeId === annual.id);
    assert.equal(summary.total, 48, '2027 + 2028 upfront grants');
    const y2027 = summary.periods.find((p) => p.fromDate === '2027-01-01');
    assert.ok(y2027 && y2027.total === 24 && y2027.available === 24);

    upsertEntitlement(db, clock, e.id, annual.id, { daysPerYear: 24, accrualMode: 'upfront', carryoverDays: 5 });
    const again = leave.leaveSummary(db, e.id).find((t) => t.leaveTypeId === annual.id);
    assert.equal(again.total, 48, 'no duplicate allocations on re-save');
    assert.equal(listEntitlements(db, e.id).length, 1, 'still one rule (upsert)');

    const removed = removeEntitlement(db, clock, e.id, row.id);
    assert.equal(removed.ok, true);
    assert.equal(listEntitlements(db, e.id).length, 0);
    assert.throws(() => removeEntitlement(db, clock, e.id, row.id), /not found/);
  });

  test('monthly accrual credits only the elapsed share, reaching the full amount by year end', () => {
    const { db, clock, annual, emp } = setup();
    const e = emp();
    upsertEntitlement(db, clock, e.id, annual.id, { daysPerYear: 12, accrualMode: 'monthly' });
    const ent = listEntitlements(db, e.id)[0];
    // clock today = 2027-03-10 (69 days into the year)
    const march = entitlementYearAmount(db, ent, 2027, '2027-03-10');
    assert.ok(march > 0 && march < 12, `mid-year credit is partial (${march})`);
    assert.equal(march, Math.round(((12 * 69) / 365) * 100) / 100);
    assert.equal(entitlementYearAmount(db, ent, 2027, '2027-12-31'), 12);
    assert.equal(entitlementYearAmount(db, ent, 2027, '2026-12-31'), 0, 'nothing before the year starts');
    const summary = leave.leaveSummary(db, e.id).find((t) => t.leaveTypeId === annual.id);
    const y2027 = summary.periods.find((p) => p.fromDate === '2027-01-01');
    assert.equal(y2027.total, march, 'ledger holds the accrued-to-date credit');
  });

  test('a mid-year effective window pro-rates the upfront grant', () => {
    const { db, clock, annual, emp } = setup();
    const e = emp();
    upsertEntitlement(db, clock, e.id, annual.id, { daysPerYear: 24, accrualMode: 'upfront', validFrom: '2027-07-01' });
    const ent = listEntitlements(db, e.id)[0];
    const amount = entitlementYearAmount(db, ent, 2027, '2027-03-10');
    // Jul 1 .. Dec 31 = 184 of 365 days
    assert.equal(amount, Math.round(24 * (184 / 365) * 100) / 100);
    const breakdown = entitlementBreakdown(db, clock, e.id, 2027);
    assert.equal(breakdown[0].coveredFrom, '2027-07-01');
    assert.equal(breakdown[0].coveredTo, '2027-12-31');
    assert.equal(breakdown[0].periodFrom, '2027-01-01');
  });

  test('company year bounds follow the leave_year_start setting', () => {
    const { db } = setup();
    assert.deepEqual(companyYearBounds(db, 2027), { from: '2027-01-01', to: '2027-12-31' });
    assert.equal(yearOfDate(db, '2027-06-15'), 2027);
  });

  test('ensureYearAllocations never doubles an existing manual allocation', () => {
    const { db, clock, annual, emp } = setup();
    const e = emp();
    leave.createAllocation(db, clock, { employeeId: e.id, leaveTypeId: annual.id, fromDate: '2027-01-01', toDate: '2027-12-31', leaves: 10 });
    upsertEntitlement(db, clock, e.id, annual.id, { daysPerYear: 24, accrualMode: 'upfront' });
    const summary = leave.leaveSummary(db, e.id).find((t) => t.leaveTypeId === annual.id);
    const y2027 = summary.periods.find((p) => p.fromDate === '2027-01-01');
    assert.equal(y2027.total, 10, 'manual grant kept, entitlement did not stack on top');
    const retry = ensureYearAllocations(db, clock, e.id, 2027);
    assert.equal(retry.created.length, 0);
  });
});

describe('leave settings: planned-leave patterns', () => {
  test('yearly range, nth weekday and every-N-months occurrences are exact', () => {
    const yearly = { kind: 'yearly_range', month: 8, start_day: 10, duration_days: 3, valid_from: null, valid_until: null };
    assert.deepEqual(patternOccurrences(yearly, '2027-01-01', '2027-12-31'), ['2027-08-10', '2027-08-11', '2027-08-12']);

    const lastMonMar = { kind: 'nth_yearly', month: 3, nth: -1, weekday: 1, duration_days: 1, valid_from: null, valid_until: null };
    assert.deepEqual(patternOccurrences(lastMonMar, '2027-01-01', '2027-12-31'), ['2027-03-29']);

    const every2 = { kind: 'every_months', interval_months: 2, anchor_date: '2027-01-05', duration_days: 2, valid_from: null, valid_until: null };
    assert.deepEqual(patternOccurrences(every2, '2027-01-01', '2027-07-31'),
      ['2027-01-05', '2027-01-06', '2027-03-05', '2027-03-06', '2027-05-05', '2027-05-06', '2027-07-05', '2027-07-06']);

    // 5th Monday of Feb 2027 does not exist (Mondays: 1, 8, 15, 22)
    const fifthMonFeb = { kind: 'nth_yearly', month: 2, nth: 5, weekday: 1, duration_days: 1, valid_from: null, valid_until: null };
    assert.deepEqual(patternOccurrences(fifthMonFeb, '2027-01-01', '2027-12-31'), []);

    const windowed = { ...yearly, valid_from: '2027-08-11', valid_until: '2027-08-11' };
    assert.deepEqual(patternOccurrences(windowed, '2027-01-01', '2027-12-31'), ['2027-08-11']);

    assert.match(patternLabel(lastMonMar), /last Monday of March/);
    assert.match(patternLabel(yearly), /Every year August 10/);
  });

  test('pattern CRUD + preview conflicts through the service', () => {
    const { db, clock, casual, emp } = setup();
    const e = emp();
    const created = leavePatternService.create(db, clock, e.id, { leaveTypeId: casual.id, kind: 'yearly_range', month: 8, startDay: 10, durationDays: 2, note: 'Summer break' });
    assert.equal(created.kind, 'yearly_range');
    assert.equal(listPatterns(db, e.id).length, 1);

    seedAtt(db, e.id, '2027-08-11', 'P');
    const prev = previewPlannedLeave(db, e.id, '2027-01-01', '2027-12-31');
    assert.deepEqual(prev.dates.map((d) => d.date), ['2027-08-10', '2027-08-11']);
    assert.deepEqual(prev.conflicts, ['2027-08-11'], 'worked planned-leave date is flagged');

    const updated = leavePatternService.update(db, clock, e.id, created.id, { leaveTypeId: casual.id, kind: 'yearly_range', month: 9, startDay: 1, durationDays: 1 });
    assert.equal(updated.month, 9);
    assert.equal(leavePatternService.remove(db, clock, e.id, created.id).ok, true);
    assert.equal(listPatterns(db, e.id).length, 0);
    assert.throws(() => leavePatternService.remove(db, clock, e.id, created.id), /not found/);
  });
});

describe('leave settings: compensatory credits from working scheduled-off days', () => {
  test('working during approved leave banks a credit; re-scan is idempotent', () => {
    const { db, clock, annual, emp } = setup();
    const e = emp();
    leave.createAllocation(db, clock, { employeeId: e.id, leaveTypeId: annual.id, fromDate: '2027-01-01', toDate: '2027-12-31', leaves: 20 });
    const app = approveLeave(db, clock, e.id, annual.id, '2027-03-15', '2027-03-17');
    // Employee actually worked the middle day:
    db.prepare("UPDATE attendance SET status = 'P' WHERE employee_id = ? AND att_date = '2027-03-16'").run(e.id);

    const scan = scanCompCredits(db, clock, e.id, { fromDate: '2027-03-01', toDate: '2027-03-31' });
    assert.equal(scan.created.length, 1);
    assert.equal(scan.created[0].date, '2027-03-16');
    assert.equal(scan.created[0].source, 'on_leave');
    assert.equal(scan.created[0].days, 1);

    const again = scanCompCredits(db, clock, e.id, { fromDate: '2027-03-01', toDate: '2027-03-31' });
    assert.equal(again.created.length, 0);
    assert.equal(again.alreadyKnown, 1);
    const credits = listCompCredits(db, e.id);
    assert.equal(credits.length, 1);
    assert.equal(credits[0].application_id, app.id);
    assert.equal(credits[0].leave_type_id, annual.id);
  });

  test('working on a planned-leave date or a recurring day off also earns credit', () => {
    const { db, clock, casual, emp } = setup();
    const e = emp();
    leavePatternService.create(db, clock, e.id, { leaveTypeId: casual.id, kind: 'yearly_range', month: 8, startDay: 10, durationDays: 2 });
    dayOffService.create(db, e.id, { kind: 'weekly', weekday: 5, validFrom: '2027-03-01' }); // Fridays
    seedAtt(db, e.id, '2027-08-10', 'P');   // planned leave date
    seedAtt(db, e.id, '2027-08-11', 'HA');  // planned leave date, worked half
    seedAtt(db, e.id, '2027-03-05', 'P');   // a Friday day off (2027-03-05 is Friday)
    assert.equal(weekday('2027-03-05'), 5);
    seedAtt(db, e.id, '2027-03-08', 'P');   // ordinary Monday: earns nothing

    const scan = scanCompCredits(db, clock, e.id, { fromDate: '2027-03-01', toDate: '2027-08-31' });
    const byDate = Object.fromEntries(scan.created.map((c) => [c.date, c]));
    assert.equal(byDate['2027-08-10']?.source, 'on_planned');
    assert.equal(byDate['2027-08-10']?.days, 1);
    assert.equal(byDate['2027-08-11']?.source, 'on_planned');
    assert.equal(byDate['2027-08-11']?.days, 0.5);
    assert.equal(byDate['2027-03-05']?.source, 'on_dayoff');
    assert.equal(byDate['2027-03-08'], undefined, 'ordinary worked day earns no credit');
    assert.equal(compCreditDays('L'), 1);
    assert.equal(compCreditDays('LV'), 0);
  });

  test('a credit funds leave without touching the ledger, and cancel restores it', () => {
    const { db, clock, annual, emp } = setup();
    const e = emp();
    leave.createAllocation(db, clock, { employeeId: e.id, leaveTypeId: annual.id, fromDate: '2027-01-01', toDate: '2027-12-31', leaves: 5 });
    const app = approveLeave(db, clock, e.id, annual.id, '2027-03-15', '2027-03-16');
    db.prepare("UPDATE attendance SET status = 'P' WHERE employee_id = ? AND att_date = '2027-03-16'").run(e.id);
    const { created } = scanCompCredits(db, clock, e.id, { fromDate: '2027-03-01', toDate: '2027-03-31' });
    assert.equal(created.length, 1);
    const credit = created[0];

    const balanceBefore = leave.leaveSummary(db, e.id).find((t) => t.leaveTypeId === annual.id).balance;
    const { application: compApp } = leave.submitLeave(db, clock, {
      employeeId: e.id, leaveTypeId: annual.id, fromDate: '2027-03-22', toDate: '2027-03-22',
      reason: 'Compensatory day', compCreditId: credit.id,
    });
    assert.equal(compApp.comp_credit_id, credit.id);
    leave.approveLeave(db, clock, compApp.id, { approverId: compApp.approver_id });
    const balanceAfter = leave.leaveSummary(db, e.id).find((t) => t.leaveTypeId === annual.id).balance;
    assert.equal(balanceAfter, balanceBefore, 'comp-funded leave must not debit the ledger');
    const usedRow = db.prepare('SELECT * FROM employee_comp_credits WHERE id = ?').get(credit.id);
    assert.equal(usedRow.used_application_id, compApp.id);
    assert.throws(() => removeCompCredit(db, clock, e.id, credit.id), /already funded/);

    leave.cancelLeave(db, clock, compApp.id, {});
    const restored = db.prepare('SELECT * FROM employee_comp_credits WHERE id = ?').get(credit.id);
    assert.equal(restored.used_application_id, null, 'cancelling hands the credit back');
    assert.equal(removeCompCredit(db, clock, e.id, credit.id).ok, true);
  });

  test('comp validation rejects foreign, spent and too-small credits', () => {
    const { db, clock, annual, emp } = setup();
    const e = emp();
    const other = emp({ firstName: 'Omar' });
    leave.createAllocation(db, clock, { employeeId: e.id, leaveTypeId: annual.id, fromDate: '2027-01-01', toDate: '2027-12-31', leaves: 5 });
    const app = approveLeave(db, clock, e.id, annual.id, '2027-03-15', '2027-03-15');
    db.prepare("UPDATE attendance SET status = 'HA' WHERE employee_id = ? AND att_date = '2027-03-15'").run(e.id);
    const { created } = scanCompCredits(db, clock, e.id, { fromDate: '2027-03-01', toDate: '2027-03-31' });
    assert.equal(created[0].days, 0.5, 'half day worked during leave banks half a credit');

    const foreign = leave.validateApplication(db, clock, {
      employeeId: other.id, leaveTypeId: annual.id, fromDate: '2027-03-22', toDate: '2027-03-22', compCreditId: created[0].id,
    });
    assert.ok(foreign.errors.some((m) => /not found for this employee/.test(m)));

    const tooSmall = leave.validateApplication(db, clock, {
      employeeId: e.id, leaveTypeId: annual.id, fromDate: '2027-03-22', toDate: '2027-03-23', compCreditId: created[0].id,
    });
    assert.ok(tooSmall.errors.some((m) => /covers 0\.5/.test(m)));

    // Spend it on a half day, then try to spend it again.
    const { application } = leave.submitLeave(db, clock, {
      employeeId: e.id, leaveTypeId: annual.id, fromDate: '2027-03-22', toDate: '2027-03-22',
      halfDay: true, halfDayDate: '2027-03-22', compCreditId: created[0].id,
    });
    leave.approveLeave(db, clock, application.id, { approverId: application.approver_id });
    const spent = leave.validateApplication(db, clock, {
      employeeId: e.id, leaveTypeId: annual.id, fromDate: '2027-03-23', toDate: '2027-03-23',
      halfDay: true, halfDayDate: '2027-03-23', compCreditId: created[0].id,
    });
    assert.ok(spent.errors.some((m) => /already used/.test(m)));
  });
});

describe('leave settings: smart suggestions from approved history', () => {
  test('the same calendar date taken across years suggests a yearly pattern', () => {
    const { db, clock, annual, emp } = setup();
    const e = emp();
    const now = new Date().toISOString();
    const insertApp = (from, to) => db.prepare(
      `INSERT INTO leave_applications (employee_id, leave_type_id, from_date, to_date, total_days, status, posting_date, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'Approved', ?, ?, ?)`,
    ).run(e.id, annual.id, from, to, 3, from, now, now);
    insertApp('2025-08-10', '2025-08-12');
    insertApp('2026-08-10', '2026-08-12');
    insertApp('2027-08-10', '2027-08-12');
    const suggestions = detectPlannedSuggestions(db, e.id, clock);
    const yearly = suggestions.find((s) => s.kind === 'yearly_range');
    assert.ok(yearly, 'yearly anniversary suggested');
    assert.equal(yearly.month, 8);
    assert.equal(yearly.startDay, 10);
    assert.equal(yearly.durationDays, 3);
    assert.equal(yearly.leaveTypeId, annual.id);
    // Once the pattern exists, the suggestion goes quiet.
    leavePatternService.create(db, clock, e.id, { leaveTypeId: annual.id, kind: 'yearly_range', month: 8, startDay: 10, durationDays: 3 });
    assert.ok(!detectPlannedSuggestions(db, e.id, clock).some((s) => s.kind === 'yearly_range'));
  });

  test('no suggestions without enough history', () => {
    const { db, clock, emp } = setup();
    assert.deepEqual(detectPlannedSuggestions(db, emp().id, clock), []);
  });
});

describe('leave settings: profile bundle', () => {
  test('bundle scans credits, ensures the year grant and returns everything the tab needs', () => {
    const { db, clock, annual, casual, emp } = setup();
    const e = emp();
    upsertEntitlement(db, clock, e.id, annual.id, { daysPerYear: 20, accrualMode: 'upfront' });
    leavePatternService.create(db, clock, e.id, { leaveTypeId: casual.id, kind: 'yearly_range', month: 2, startDay: 10, durationDays: 2 });
    seedAtt(db, e.id, '2027-02-10', 'P');
    const bundle = employeeLeaveSettings(db, clock, e.id);
    assert.equal(bundle.entitlements.length, 1);
    assert.equal(bundle.breakdown[0].amount, 20);
    assert.equal(bundle.patterns.length, 1);
    assert.equal(bundle.credits.length, 1, 'profile view itself banks the compensatory credit');
    assert.equal(bundle.credits[0].source, 'on_planned');
    assert.ok(bundle.types.length >= 3);
    assert.ok(bundle.previewDates.some((d) => d.date === '2027-02-10'));
    assert.deepEqual(bundle.previewConflicts, ['2027-02-10']);
  });
});

describe('leave settings: HTTP CRUD', () => {
  test('entitlement upsert, pattern CRUD, preview, scan and credit delete through the API', async () => {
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
      const annual = (await req('POST', '/api/leave-types', { nameEn: 'Annual', maxLeavesPerPeriod: 30, allowHalfDay: true })).json;

      const put = await req('PUT', `/api/employees/${emp.id}/leave-settings/entitlements`, { leaveTypeId: annual.id, daysPerYear: 18, accrualMode: 'upfront' });
      assert.equal(put.status, 200);
      assert.equal(put.json.days_per_year, 18);

      let bundle = (await req('GET', `/api/employees/${emp.id}/leave-settings`)).json;
      assert.equal(bundle.entitlements.length, 1);
      assert.equal(bundle.breakdown[0].amount, 18);

      const pat = await req('POST', `/api/employees/${emp.id}/leave-settings/patterns`, { leaveTypeId: annual.id, kind: 'yearly_range', month: 8, startDay: 10, durationDays: 2 });
      assert.equal(pat.status, 200);
      const prev = await req('GET', `/api/employees/${emp.id}/leave-settings/patterns/preview?from=2027-01-01&to=2027-12-31`);
      assert.deepEqual(prev.json.dates.map((d) => d.date), ['2027-08-10', '2027-08-11']);
      assert.equal((await req('PUT', `/api/employees/${emp.id}/leave-settings/patterns/${pat.json.id}`, { leaveTypeId: annual.id, kind: 'yearly_range', month: 8, startDay: 12, durationDays: 1 })).json.start_day, 12);
      assert.equal((await req('DELETE', `/api/employees/${emp.id}/leave-settings/patterns/${pat.json.id}`)).status, 200);

      const badPat = await req('POST', `/api/employees/${emp.id}/leave-settings/patterns`, { leaveTypeId: annual.id, kind: 'yearly_range', month: 13, startDay: 1 });
      assert.equal(badPat.status, 400);

      const scan = await req('POST', `/api/employees/${emp.id}/leave-settings/comp-scan`, {});
      assert.equal(scan.status, 200);

      assert.equal((await req('DELETE', `/api/employees/${emp.id}/leave-settings/entitlements/${put.json.id}`)).status, 200);
      bundle = (await req('GET', `/api/employees/${emp.id}/leave-settings`)).json;
      assert.equal(bundle.entitlements.length, 0);
    } finally {
      server.close();
    }
  });
});
