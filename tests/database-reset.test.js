import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { setup } from './helpers.js';
import { resetDatabase, setSetting, getAllSettings, notify, audit } from '../src/services/common.js';
import { hasData, seedDemo } from '../src/services/seed.js';
import { peopleService } from '../src/services/people.js';
import { createServer } from '../src/server.js';

const APP_TABLES = [
  'settings', 'departments', 'employees',
  'leave_types', 'leave_policies', 'leave_policy_rows', 'leave_policy_assignments', 'leave_allocations',
  'leave_applications', 'leave_block_list', 'leave_ledger', 'attendance', 'audit_log', 'notifications', 'employee_recurring_offs',
  'employee_leave_entitlements', 'employee_leave_patterns', 'employee_comp_credits',
  'email_outbox', 'leave_type_employees', 'leave_type_departments',
];

describe('database reset (Settings → Database → Erase all data)', () => {
  test('refuses without the exact DELETE confirmation and leaves data untouched', () => {
    const { db, emp } = setup();
    emp();
    const employeesBefore = db.prepare('SELECT COUNT(*) AS n FROM employees').get().n;
    assert.ok(employeesBefore > 0);
    for (const confirmation of [undefined, null, '', 'delete', 'DELETE ', 'Yes', true, 1]) {
      assert.throws(() => resetDatabase(db, confirmation), /DELETE/);
    }
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM employees').get().n, employeesBefore);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM departments').get().n, 1);
    db.close();
  });

  test('erases every table, restores factory settings, restarts ids, and the app works again', () => {
    const { db, clock, emp } = setup();
    emp();
    setSetting(db, 'company_name', 'Acme');
    setSetting(db, 'employee_series_next', '42');
    notify(db, { title: 'Hello' });
    audit(db, 'employee', 1, 'test');

    const result = resetDatabase(db, 'DELETE');
    assert.equal(result.ok, true);
    assert.ok(result.tables >= APP_TABLES.length);

    for (const table of APP_TABLES) {
      const { n } = db.prepare(`SELECT COUNT(*) AS n FROM "${table}"`).get();
      if (table === 'settings') assert.equal(n, 16, 'factory settings restored');
      else assert.equal(n, 0, `${table} should be empty`);
    }

    const settings = getAllSettings(db);
    assert.equal(settings.company_name, 'My Company');
    assert.equal(settings.timezone, 'Europe/Amsterdam');
    assert.equal(settings.employee_series_next, '1');

    // Schema untouched: still v7, and id sequences restart at 1.
    assert.equal(db.prepare('PRAGMA user_version').get().user_version, 7);
    for (const gone of ['branches', 'designations']) {
      assert.equal(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?").get(gone), undefined, `${gone} table is gone`);
    }
    const empCols = db.prepare("SELECT name FROM pragma_table_info('employees')").all().map((r) => r.name);
    assert.ok(!empCols.includes('branch_id') && !empCols.includes('designation_id'), 'employee branch/designation columns are gone');
    assert.equal(hasData(db), false);
    const fresh = peopleService.createDepartment(db, { nameEn: 'New Dept', nameAr: 'قسم جديد' });
    assert.equal(fresh.id, 1);

    // Demo data loads cleanly into the erased database.
    db.prepare('DELETE FROM departments').run();
    const seeded = seedDemo(db, clock);
    assert.equal(seeded.employees, 4);
    assert.equal(seeded.leaveTypes, 6);
    db.close();
  });

  test('HTTP: confirmation is required; meta and settings come back empty/default', async () => {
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
      const created = await req('POST', '/api/departments', { nameEn: 'Ops', nameAr: 'العمليات' });
      assert.equal(created.status, 200);

      for (const body of [{}, { confirmation: 'delete' }, { confirmation: 'yes' }]) {
        const refused = await req('POST', '/api/settings/reset-database', body);
        assert.equal(refused.status, 400, JSON.stringify(body));
      }

      const done = await req('POST', '/api/settings/reset-database', { confirmation: 'DELETE' });
      assert.equal(done.status, 200);
      assert.equal(done.json.ok, true);

      const meta = await req('GET', '/api/meta');
      assert.equal(meta.json.hasData, false);
      assert.deepEqual(meta.json.departments, []);
      assert.deepEqual(meta.json.employees, []);
      assert.deepEqual(meta.json.leaveTypes, []);

      const settings = await req('GET', '/api/settings');
      assert.equal(settings.json.company_name, 'My Company');
      assert.equal(settings.json.employee_series_next, '1');
    } finally {
      server.close();
    }
  });
});
