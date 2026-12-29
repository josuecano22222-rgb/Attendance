import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { MIGRATIONS } from '../src/core/schema.js';
import { migrate } from '../src/core/db.js';
import { createServer } from '../src/server.js';
import { holidayService } from '../src/services/people.js';

describe('database migration to the ten codes', () => {
  test('a v1 database upgrades: old status names become codes and new columns appear', () => {
    const db = new DatabaseSync(':memory:');
    db.exec('PRAGMA foreign_keys = ON');
    db.exec(MIGRATIONS[0]);
    db.exec('PRAGMA user_version = 1');
    const dept = db.prepare("INSERT INTO departments (name_en) VALUES ('Ops')").run();
    const emp = db.prepare(
      `INSERT INTO employees (employee_number, first_name, department_id, joining_date, created_at, updated_at)
       VALUES ('EMP-0001', 'Old', ?, '2025-01-01', '2025-01-01T00:00:00Z', '2025-01-01T00:00:00Z')`,
    ).run(dept.lastInsertRowid);
    const ins = db.prepare("INSERT INTO attendance (employee_id, att_date, status, created_at, updated_at) VALUES (?, ?, ?, '2025-01-02T00:00:00Z', '2025-01-02T00:00:00Z')");
    ins.run(emp.lastInsertRowid, '2027-03-08', 'Present');
    ins.run(emp.lastInsertRowid, '2027-03-09', 'Work From Home');
    ins.run(emp.lastInsertRowid, '2027-03-10', 'On Leave');
    db.prepare("INSERT INTO leave_types (name_en) VALUES ('Annual')").run();

    migrate(db);

    assert.deepEqual(
      db.prepare('SELECT att_date, status FROM attendance ORDER BY att_date').all().map((r) => r.status),
      ['P', 'FP', 'LV'],
    );
    assert.equal(db.prepare('SELECT marital_status FROM employees').get().marital_status, '');
    assert.equal(db.prepare('SELECT marital_eligibility FROM leave_types').get().marital_eligibility, 'Any');
    assert.throws(() => ins.run(emp.lastInsertRowid, '2027-03-11', 'Present'), /CHECK/);
    db.close();
  });
});

describe('http api', () => {
  test('meta, bulk update, codes, masters, policy delete, notifications and exports', async () => {
    const { server, ctx } = createServer({ dbFile: ':memory:' });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${server.address().port}`;
    const req = async (method, path, body) => {
      const res = await fetch(base + path, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
      const text = await res.text();
      let json = null;
      try { json = JSON.parse(text); } catch { /* csv / html */ }
      return { status: res.status, json, text };
    };
    try {
      const meta = await req('GET', '/api/meta');
      assert.equal(meta.status, 200);
      assert.deepEqual(meta.json.statuses.map((s) => s.code), ['P', 'L', 'A', 'FP', 'HA', 'HP', 'LV', 'S', 'TA', 'TC']);
      const today = meta.json.today;

      const dept = (await req('POST', '/api/departments', { nameEn: 'Ops' })).json;
      const ann = (await req('POST', '/api/employees', { firstName: 'Ann', lastName: 'A', maritalStatus: 'Married', departmentId: dept.id, joiningDate: '2025-01-01' })).json;
      const ben = (await req('POST', '/api/employees', { firstName: 'Ben', lastName: 'B', maritalStatus: 'Married', departmentId: dept.id, joiningDate: '2025-01-01' })).json;
      assert.equal(ann.marital_status, 'Married');

      const bulk = await req('POST', '/api/employees/bulk-update', { ids: [ann.id, ben.id, 99999], set: { maritalStatus: 'Single' } });
      assert.equal(bulk.status, 200);
      assert.deepEqual(bulk.json.updated.sort(), [ann.id, ben.id].sort());
      assert.equal(bulk.json.failed.length, 1);
      assert.equal((await req('GET', `/api/employees/${ann.id}`)).json.marital_status, 'Single');

      assert.equal((await req('POST', '/attendance'.replace('/attendance', '/api/attendance'), { employeeId: ann.id, date: today, status: 'TA' })).status, 200);
      assert.equal((await req('POST', '/api/attendance', { employeeId: ben.id, date: today, status: 'L' })).status, 200);
      const badCode = await req('POST', '/api/attendance', { employeeId: ann.id, date: today, status: 'Present' });
      assert.equal(badCode.status, 400);
      assert.match(badCode.json.error.message, /Choose a status/);
      const dash = await req('GET', '/api/dashboard');
      assert.equal(dash.json.cards.presentToday, 2, 'TA and L both count as present');
      assert.equal(dash.json.cards.unmarkedToday, 0);

      const branch = (await req('POST', '/api/branches', { nameEn: 'Main' })).json;
      assert.equal((await req('PUT', `/api/branches/${branch.id}`, { nameEn: 'Main Office', nameAr: 'الرئيسي' })).json.name_en, 'Main Office');
      const used = (await req('POST', '/api/branches', { nameEn: 'Used' })).json;
      await req('PUT', `/api/employees/${ann.id}`, { firstName: 'Ann', lastName: 'A', maritalStatus: 'Single', joiningDate: '2025-01-01', branchId: used.id, departmentId: dept.id, status: 'Active' });
      assert.equal((await req('DELETE', `/api/branches/${used.id}`)).status, 409);
      assert.equal((await req('DELETE', `/api/branches/${branch.id}`)).status, 200);

      const type = (await req('POST', '/api/leave-types', { nameEn: 'Annual2', maxLeavesPerPeriod: 30 })).json;
      const policy = (await req('POST', '/api/leave-policies', { name: 'Drafty', rows: [{ leaveTypeId: type.id, annual: 5, annualMarried: 7 }] })).json;
      assert.equal(policy.rows[0].annual_allocation_married, 7);
      assert.equal((await req('DELETE', `/api/leave-policies/${policy.id}`)).status, 200);

      const hl = (await req('POST', '/api/holiday-lists', { name: 'HL', fromDate: `${today.slice(0, 4)}-01-01`, toDate: `${today.slice(0, 4)}-12-31`, weeklyOff: [0, 6] })).json;
      const hol = await req('POST', `/api/holiday-lists/${hl.id}/holidays`, { holidayDate: today, descriptionEn: 'Added via alias field' });
      assert.equal(hol.status, 200, 'the UI field name holidayDate is accepted');
      assert.equal(holidayService.holidays(ctx.db, hl.id).length, 1);

      ctx.db.prepare("INSERT INTO notifications (title, is_read, created_at) VALUES ('Hi', 0, '2027-01-01T00:00:00Z')").run();
      assert.equal((await req('POST', '/api/notifications/read-all', {})).status, 200);
      assert.equal((await req('GET', '/api/notifications')).json[0].is_read, 1);

      const csv = await req('GET', `/api/export/monthly?month=${today.slice(0, 7)}`);
      assert.equal(csv.status, 200);
      const rawCsv = new Uint8Array(await (await fetch(base + `/api/export/monthly?month=${today.slice(0, 7)}`)).arrayBuffer());
      assert.deepEqual([...rawCsv.slice(0, 3)], [0xef, 0xbb, 0xbf], 'csv starts with a UTF-8 BOM');
      assert.ok(/TA/.test(csv.text) && /L/.test(csv.text), 'monthly export carries the codes');

      const home = await req('GET', '/');
      assert.equal(home.status, 200);
      assert.match(home.text, /id="app"/);
      const traversal = await req('GET', '/%2e%2e%2fpackage.json');
      assert.notEqual(traversal.status, 200);
    } finally {
      server.closeAllConnections?.();
      await new Promise((r) => server.close(r));
    }
  });
});
