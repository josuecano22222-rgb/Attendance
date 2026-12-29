import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { setup } from './helpers.js';
import { peopleService } from '../src/services/people.js';
import * as leave from '../src/services/leave.js';

const period = { fromDate: '2027-01-01', toDate: '2027-12-31' };

describe('marital status', () => {
  test('employees store Single or Married, blank is allowed, anything else is refused', () => {
    const c = setup();
    assert.equal(c.emp({ maritalStatus: 'Married' }).marital_status, 'Married');
    assert.equal(c.emp({ maritalStatus: 'Single' }).marital_status, 'Single');
    assert.equal(c.emp().marital_status, '');
    assert.throws(() => c.emp({ maritalStatus: 'Divorced' }), /Single or Married/);
  });

  test('a leave type restricted to Single is refused for married and unspecified employees', () => {
    const c = setup();
    const single = leave.leaveTypeService.create(c.db, { nameEn: 'Single-only', maritalEligibility: 'Single', maxLeavesPerPeriod: 5 });
    const married = c.emp({ firstName: 'Mari', maritalStatus: 'Married' });
    const blank = c.emp({ firstName: 'Blank' });
    const solo = c.emp({ firstName: 'Solo', maritalStatus: 'Single' });
    leave.createAllocation(c.db, c.clock, { employeeId: solo.id, leaveTypeId: single.id, ...period, leaves: 5 });
    leave.createAllocation(c.db, c.clock, { employeeId: married.id, leaveTypeId: c.annual.id, ...period, leaves: 5 }).allocationId;
    const check = (e) => leave.validateApplication(c.db, c.clock, { employeeId: e.id, leaveTypeId: single.id, fromDate: '2027-03-08', toDate: '2027-03-08' });
    assert.ok(check(married).errors.some((x) => /only available to single/.test(x)));
    assert.ok(check(blank).errors.some((x) => /set Blank's marital status/.test(x)));
    assert.ok(!check(solo).errors.some((x) => /only available/.test(x)));
    assert.throws(() => leave.createAllocation(c.db, c.clock, { employeeId: married.id, leaveTypeId: single.id, ...period, leaves: 2 }), /only available to single/);
  });

  test('policy rows give married employees their own amount; ineligible types are skipped', () => {
    const c = setup();
    const single = leave.leaveTypeService.create(c.db, { nameEn: 'Family leave', maritalEligibility: 'Married', maxLeavesPerPeriod: 30 });
    const pol = leave.policyService.create(c.db, c.clock, {
      name: 'Standard', rows: [
        { leaveTypeId: c.annual.id, annual: 12, annualMarried: 15 },
        { leaveTypeId: single.id, annual: 3 },
      ],
    });
    leave.policyService.submit(c.db, c.clock, pol.id);
    const married = c.emp({ firstName: 'Mo', maritalStatus: 'Married' });
    const plainPlan = leave.policyPlan(c.db, c.emp({ firstName: 'Pa', maritalStatus: 'Single' }), pol, period.fromDate, period.toDate);
    assert.deepEqual(plainPlan.rows.map((r) => r.amount), [12]);
    assert.equal(plainPlan.skipped.length, 1);
    const marriedPlan = leave.policyPlan(c.db, married, pol, period.fromDate, period.toDate);
    assert.deepEqual(marriedPlan.rows.map((r) => [r.leaveTypeId, r.amount]).sort(), [[c.annual.id, 15], [single.id, 3]].sort());
  });

  test('the married amount cannot exceed the leave type maximum', () => {
    const c = setup();
    assert.throws(() => leave.policyService.create(c.db, c.clock, {
      name: 'Too big', rows: [{ leaveTypeId: c.casual.id, annual: 4, annualMarried: 9 }],
    }), /exceeds it/);
  });

  test('bulk update changes only the chosen field and reports the employees it could not save', () => {
    const c = setup();
    const a = c.emp({ firstName: 'Ann' });
    const b = c.emp({ firstName: 'Ben' });
    const r = peopleService.bulkUpdate(c.db, [a.id, b.id, 99999], { maritalStatus: 'Married' });
    assert.deepEqual(r.updated.sort(), [a.id, b.id].sort());
    assert.equal(r.failed.length, 1);
    assert.equal(peopleService.get(c.db, a.id).marital_status, 'Married');
    assert.equal(peopleService.get(c.db, a.id).first_name, 'Ann', 'other fields are unchanged');
    assert.throws(() => peopleService.bulkUpdate(c.db, [a.id], { firstName: 'X' }), /Choose at least one field/);
  });
});
