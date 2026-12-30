import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { setup } from './helpers.js';
import * as leave from '../src/services/leave.js';
import { peopleService } from '../src/services/people.js';
import { createServer } from '../src/server.js';

const period = { fromDate: '2027-01-01', toDate: '2027-12-31' };

describe('leave type audience: employees, departments, marital status', () => {
  test('a type assigned to specific employees is only eligible to them', () => {
    const c = setup();
    const solo = c.emp({ firstName: 'Solo', maritalStatus: 'Married' });
    const other = c.emp({ firstName: 'Other', maritalStatus: 'Married' });
    const t = leave.leaveTypeService.create(c.db, { nameEn: 'Named only', employeeIds: [solo.id], maxLeavesPerPeriod: 10 });
    assert.deepEqual(t.employee_ids, [solo.id]);
    assert.deepEqual(t.eligibility.employeeIds, [solo.id]);

    const ok = leave.validateApplication(c.db, c.clock, { employeeId: solo.id, leaveTypeId: t.id, fromDate: '2027-03-16', toDate: '2027-03-16' });
    assert.ok(!ok.errors.some((x) => /assigned/.test(x)), ok.errors.join('; '));
    const no = leave.validateApplication(c.db, c.clock, { employeeId: other.id, leaveTypeId: t.id, fromDate: '2027-03-16', toDate: '2027-03-16' });
    assert.ok(no.errors.some((x) => /only available to assigned employees/.test(x) && /Solo/.test(x)), no.errors.join('; '));

    leave.createAllocation(c.db, c.clock, { employeeId: solo.id, leaveTypeId: t.id, ...period, leaves: 5 });
    assert.throws(
      () => leave.createAllocation(c.db, c.clock, { employeeId: other.id, leaveTypeId: t.id, ...period, leaves: 5 }),
      /only available to assigned employees/,
    );
    const summary = leave.leaveSummary(c.db, other.id).find((s) => s.leaveTypeId === t.id);
    assert.equal(summary.eligible, false);
    assert.equal(summary.selectable, false);
    assert.match(summary.eligibilityError, /assigned employees/);
  });

  test('a type assigned to departments includes their sub-departments', () => {
    const c = setup();
    const sales = peopleService.createDepartment(c.db, { nameEn: 'Sales', nameAr: 'المبيعات' });
    const retail = peopleService.createDepartment(c.db, { nameEn: 'Retail', parentId: sales.id });
    const inSales = c.emp({ firstName: 'InSales', departmentId: sales.id });
    const inRetail = c.emp({ firstName: 'InRetail', departmentId: retail.id });
    const inOps = c.emp({ firstName: 'InOps' }); // setup department
    const t = leave.leaveTypeService.create(c.db, { nameEn: 'Sales leave', departmentIds: [sales.id], maxLeavesPerPeriod: 10 });
    assert.deepEqual(t.department_ids, [sales.id]);

    for (const e of [inSales, inRetail]) {
      const v = leave.validateApplication(c.db, c.clock, { employeeId: e.id, leaveTypeId: t.id, fromDate: '2027-03-16', toDate: '2027-03-16' });
      assert.ok(!v.errors.some((x) => /assigned departments/.test(x)), `${e.first_name}: ${v.errors.join('; ')}`);
    }
    const no = leave.validateApplication(c.db, c.clock, { employeeId: inOps.id, leaveTypeId: t.id, fromDate: '2027-03-16', toDate: '2027-03-16' });
    assert.ok(no.errors.some((x) => /only available to assigned departments/.test(x) && /Sales/.test(x)), no.errors.join('; '));
    assert.equal(leave.isEligibleForLeaveType(c.db, inRetail, t), true);
    assert.equal(leave.isEligibleForLeaveType(c.db, inOps, t), false);
  });

  test('set restrictions combine: department + marital status must both be met', () => {
    const c = setup();
    const sales = peopleService.createDepartment(c.db, { nameEn: 'Sales' });
    const marriedIn = c.emp({ firstName: 'MarIn', departmentId: sales.id, maritalStatus: 'Married' });
    const singleIn = c.emp({ firstName: 'SinIn', departmentId: sales.id, maritalStatus: 'Single' });
    const marriedOut = c.emp({ firstName: 'MarOut', maritalStatus: 'Married' });
    const t = leave.leaveTypeService.create(c.db, { nameEn: 'Sales family', departmentIds: [sales.id], maritalEligibility: 'Married', maxLeavesPerPeriod: 10 });
    const check = (e) => leave.validateApplication(c.db, c.clock, { employeeId: e.id, leaveTypeId: t.id, fromDate: '2027-03-16', toDate: '2027-03-16' });
    assert.ok(!check(marriedIn).errors.some((x) => /only available/.test(x)), check(marriedIn).errors.join('; '));
    assert.ok(check(singleIn).errors.some((x) => /only available to married/.test(x)), check(singleIn).errors.join('; '));
    assert.ok(check(marriedOut).errors.some((x) => /assigned departments/.test(x)), check(marriedOut).errors.join('; '));
  });

  test('policies skip types whose audience excludes the employee, for every dimension', () => {
    const c = setup();
    const sales = peopleService.createDepartment(c.db, { nameEn: 'Sales' });
    const deptType = leave.leaveTypeService.create(c.db, { nameEn: 'Dept type', departmentIds: [sales.id], maxLeavesPerPeriod: 20 });
    const empType = leave.leaveTypeService.create(c.db, { nameEn: 'Emp type', employeeIds: [c.mgr.id], maxLeavesPerPeriod: 20 });
    const pol = leave.policyService.create(c.db, c.clock, {
      name: 'Scoped',
      rows: [
        { leaveTypeId: c.annual.id, annual: 12 },
        { leaveTypeId: deptType.id, annual: 4 },
        { leaveTypeId: empType.id, annual: 3 },
      ],
    });
    leave.policyService.submit(c.db, c.clock, pol.id);
    const plain = c.emp({ firstName: 'Plain' });
    const plan = leave.policyPlan(c.db, plain, pol, period.fromDate, period.toDate);
    assert.deepEqual(plan.rows.map((r) => r.leaveTypeId), [c.annual.id]);
    assert.equal(plan.skipped.length, 2);
    assert.ok(plan.skipped.every((s) => s.reason), 'each skipped type carries its reason');

    const sellerEmp = c.emp({ firstName: 'Seller', departmentId: sales.id });
    const sellerPlan = leave.policyPlan(c.db, sellerEmp, pol, period.fromDate, period.toDate);
    assert.deepEqual(sellerPlan.rows.map((r) => r.leaveTypeId).sort(), [c.annual.id, deptType.id].sort());
  });

  test('updating a type replaces the assignment lists, and omitting them keeps them', () => {
    const c = setup();
    const a = c.emp({ firstName: 'Aye' });
    const b = c.emp({ firstName: 'Bee' });
    const t = leave.leaveTypeService.create(c.db, { nameEn: 'Scoped', employeeIds: [a.id] });
    // Partial update (name only) must not clear the assignment.
    const renamed = leave.leaveTypeService.update(c.db, t.id, { nameEn: 'Scoped renamed' });
    assert.deepEqual(renamed.employee_ids, [a.id]);
    // Explicit lists replace the assignment; [] clears the restriction.
    const widened = leave.leaveTypeService.update(c.db, t.id, { employeeIds: [a.id, b.id] });
    assert.deepEqual(widened.employee_ids, [a.id, b.id].sort());
    const opened = leave.leaveTypeService.update(c.db, t.id, { employeeIds: [] });
    assert.deepEqual(opened.employee_ids, []);
    assert.equal(leave.isEligibleForLeaveType(c.db, b, opened), true);
  });

  test('the structured eligibility object is accepted, and unknown ids are refused', () => {
    const c = setup();
    const a = c.emp({ firstName: 'Arch' });
    const t = leave.leaveTypeService.create(c.db, { nameEn: 'Structured', eligibility: { employeeIds: [a.id], maritalEligibility: 'Any' } });
    assert.deepEqual(t.employee_ids, [a.id]);
    assert.throws(() => leave.leaveTypeService.create(c.db, { nameEn: 'Bad emp', employeeIds: [99999] }), /Employee 99999 not found/);
    assert.throws(() => leave.leaveTypeService.create(c.db, { nameEn: 'Bad dept', departmentIds: [99999] }), /Department 99999 not found/);
    assert.throws(() => leave.leaveTypeService.create(c.db, { nameEn: 'Bad shape', employeeIds: a.id }), /must be a list of ids/);
  });

  test('bulk type allocation previews ineligible employees as skipped with the reason', () => {
    const c = setup();
    const sales = peopleService.createDepartment(c.db, { nameEn: 'Sales' });
    const seller = c.emp({ firstName: 'Seller', departmentId: sales.id });
    const ops = c.emp({ firstName: 'Opsguy' });
    const t = leave.leaveTypeService.create(c.db, { nameEn: 'Sales only', departmentIds: [sales.id], maxLeavesPerPeriod: 10 });
    const preview = leave.bulkPreview(c.db, { mode: 'type', leaveTypeId: t.id, days: 3, ...period });
    assert.ok(preview.rows.some((r) => r.id === seller.id));
    assert.ok(!preview.rows.some((r) => r.id === ops.id));
    assert.ok(preview.skipped.some((s) => s.id === ops.id && /assigned departments/.test(s.reason)));
  });

  test('deleting an employee or department removes them from audiences (cascade)', () => {
    const c = setup();
    const a = c.emp({ firstName: 'Temp' }); // no records yet, so deletable
    const t = leave.leaveTypeService.create(c.db, { nameEn: 'Temp scoped', employeeIds: [a.id] });
    peopleService.remove(c.db, a.id);
    assert.deepEqual(leave.getLeaveType(c.db, t.id).employee_ids, []);
  });
});

describe('leave type audience over http', () => {
  test('create/list round-trip carries employee_ids, department_ids and eligibility', async () => {
    const { server, attendanceToken } = createServer({ dbFile: ':memory:' });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${server.address().port}`;
    const req = async (method, path, body) => {
      const res = await fetch(base + path, { method, headers: body ? { 'Content-Type': 'application/json', 'X-Attendance-Token': attendanceToken } : (method === 'GET' ? {} : { 'X-Attendance-Token': attendanceToken, 'Content-Type': 'application/json' }), body: body ? JSON.stringify(body) : undefined });
      return { status: res.status, json: await res.json().catch(() => null) };
    };
    try {
      const dept = (await req('POST', '/api/departments', { nameEn: 'Ops' })).json;
      const emp = (await req('POST', '/api/employees', { firstName: 'Ann', lastName: 'A', departmentId: dept.id, joiningDate: '2025-01-01' })).json;
      const created = await req('POST', '/api/leave-types', { nameEn: 'Scoped API', employeeIds: [emp.id], departmentIds: [dept.id], maritalEligibility: 'Single' });
      assert.equal(created.status, 200, JSON.stringify(created.json));
      assert.deepEqual(created.json.employee_ids, [emp.id]);
      assert.deepEqual(created.json.department_ids, [dept.id]);
      assert.deepEqual(created.json.eligibility, { employeeIds: [emp.id], departmentIds: [dept.id], maritalEligibility: 'Single' });
      const listed = (await req('GET', '/api/leave-types')).json.find((x) => x.id === created.json.id);
      assert.deepEqual(listed.employee_ids, [emp.id]);
      const bad = await req('POST', '/api/leave-types', { nameEn: 'Bad', employeeIds: [99999] });
      assert.equal(bad.status, 400);
    } finally {
      server.closeAllConnections?.();
      await new Promise((r) => server.close(r));
    }
  });
});
