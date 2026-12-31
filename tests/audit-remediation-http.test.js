// HTTP regression tests for the Dec 2026 technical audit (A-01, A-17, A-19, A-21, A-32).
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createServer } from '../src/server.js';
import { peopleService } from '../src/services/people.js';
import * as leave from '../src/services/leave.js';

async function start(options = {}) {
  const ctx = createServer({ dbFile: ':memory:', ...options });
  await new Promise((r) => ctx.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${ctx.server.address().port}`;
  const token = ctx.attendanceToken;
  const req = async (method, path, { body, cookie } = {}) => {
    const headers = { 'X-Attendance-Token': token };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (cookie) headers.Cookie = cookie;
    const res = await fetch(base + path, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
    const setCookie = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
    const sessionCookie = setCookie.map((c) => c.split(';')[0]).find((c) => c.startsWith('attendance_session='));
    const text = await res.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch { /* binary */ }
    return { status: res.status, json, sessionCookie, raw: text };
  };
  const close = () => new Promise((r) => ctx.server.close(r));
  return { ...ctx, base, req, close };
}

describe('A-01: login, roles and server-derived approver identity', () => {
  test('setup creates the first admin; unauthenticated API access is refused; roles gate writes and backup', async () => {
    const s = await start({ requireAuth: true });
    try {
      const status = await s.req('GET', '/api/auth/status');
      assert.equal(status.status, 200);
      assert.equal(status.json.setupNeeded, true);
      assert.equal(status.json.authenticated, false);

      assert.equal((await s.req('GET', '/api/meta')).status, 401, 'meta refused before sign-in');

      const badLogin = await s.req('POST', '/api/auth/login', { body: { username: 'admin', password: 'wrong-pass' } });
      assert.equal(badLogin.status, 401);

      const setupRes = await s.req('POST', '/api/auth/setup', { body: { username: 'admin', password: 'admin-pass-1' } });
      assert.equal(setupRes.status, 200, JSON.stringify(setupRes.json));
      assert.equal(setupRes.json.role, 'admin');
      const adminCookie = setupRes.sessionCookie;
      assert.ok(adminCookie, 'setup issues a session cookie');

      assert.equal((await s.req('GET', '/api/meta', { cookie: adminCookie })).status, 200);
      assert.equal((await s.req('POST', '/api/auth/setup', { body: { username: 'second', password: 'second-pass' } })).status, 403, 'setup only works when no users exist');

      // Data setup as admin.
      const dept = (await s.req('POST', '/api/departments', { cookie: adminCookie, body: { nameEn: 'Ops' } })).json;
      const mgr = (await s.req('POST', '/api/employees', { cookie: adminCookie, body: { firstName: 'Mona', lastName: 'Boss', departmentId: dept.id, joiningDate: '2025-01-01' } })).json;
      const emp = (await s.req('POST', '/api/employees', { cookie: adminCookie, body: { firstName: 'Eve', lastName: 'Worker', departmentId: dept.id, joiningDate: '2025-01-01', reportsToId: mgr.id } })).json;
      const type = (await s.req('POST', '/api/leave-types', { cookie: adminCookie, body: { nameEn: 'Annual', allowHalfDay: true } })).json;
      await s.req('POST', '/api/leave-allocations', { cookie: adminCookie, body: { employeeId: emp.id, leaveTypeId: type.id, fromDate: '2020-01-01', toDate: '2030-12-31', leaves: 20 } });
      const app = (await s.req('POST', '/api/leave-applications', {
        cookie: adminCookie,
        body: { employeeId: emp.id, leaveTypeId: type.id, fromDate: '2027-03-15', toDate: '2027-03-16', approverId: mgr.id, reason: 'trip' },
      })).json.application;
      assert.ok(app?.id, JSON.stringify(app));

      // Manager user linked to the manager employee; viewer user read-only.
      const mgrUser = await s.req('POST', '/api/users', { cookie: adminCookie, body: { username: 'boss', password: 'boss-pass-1', role: 'manager', employeeId: mgr.id } });
      assert.equal(mgrUser.status, 200, JSON.stringify(mgrUser.json));
      const viewerUser = await s.req('POST', '/api/users', { cookie: adminCookie, body: { username: 'viewer1', password: 'viewer-pass', role: 'viewer' } });
      assert.equal(viewerUser.status, 200);

      const bossLogin = await s.req('POST', '/api/auth/login', { body: { username: 'boss', password: 'boss-pass-1' } });
      assert.equal(bossLogin.status, 200);
      const bossCookie = bossLogin.sessionCookie;

      // The caller may not name whoever they like as approver: the server derives
      // the approver from the signed-in, employee-linked manager account.
      const approve = await s.req('POST', `/api/leave-applications/${app.id}/approve`, { cookie: bossCookie, body: { approverId: 99999, note: 'ok' } });
      assert.equal(approve.status, 200, JSON.stringify(approve.json));
      assert.equal(approve.json.decided_by, mgr.id, 'decided_by is the session-linked employee, not the request field');

      const viewerLogin = await s.req('POST', '/api/auth/login', { body: { username: 'viewer1', password: 'viewer-pass' } });
      const viewerCookie = viewerLogin.sessionCookie;
      assert.equal((await s.req('GET', '/api/meta', { cookie: viewerCookie })).status, 200, 'viewer can read');
      assert.equal((await s.req('POST', '/api/departments', { cookie: viewerCookie, body: { nameEn: 'Nope' } })).status, 403, 'viewer cannot write');
      assert.equal((await s.req('GET', '/api/settings/backup', { cookie: viewerCookie })).status, 403, 'viewer cannot download the database');
      assert.equal((await s.req('GET', '/api/settings/backup', { cookie: bossCookie })).status, 403, 'manager cannot download the database (admin only)');
      assert.equal((await s.req('GET', '/api/settings/backup', { cookie: adminCookie })).status, 200, 'admin can download the database');
      assert.equal((await s.req('POST', '/api/users', { cookie: viewerCookie, body: { username: 'x', password: 'x-pass-123', role: 'viewer' } })).status, 403, 'viewer cannot manage users');

      await s.req('POST', '/api/auth/logout', { cookie: bossCookie, body: {} });
      assert.equal((await s.req('GET', '/api/meta', { cookie: bossCookie })).status, 401, 'logout invalidates the session');
    } finally {
      await s.close();
    }
  });
});

describe('A-21: settings validate real dates and the leave year start is editable', () => {
  test('tracking start rejects impossible dates; leaveYearStart round-trips', async () => {
    const s = await start();
    try {
      const bad = await s.req('PUT', '/api/settings', { body: { attendanceTrackingStart: '2026-99-99' } });
      assert.equal(bad.status, 400, '2026-99-99 must not be saved');
      const good = await s.req('PUT', '/api/settings', { body: { leaveYearStart: '04-01' } });
      assert.equal(good.status, 200, JSON.stringify(good.json));
      assert.equal(good.json.leave_year_start, '04-01');
      const badYear = await s.req('PUT', '/api/settings', { body: { leaveYearStart: '13-40' } });
      assert.equal(badYear.status, 400);
    } finally {
      await s.close();
    }
  });
});

describe('A-19: malformed bulk-mark payloads are 400s, not 500s', () => {
  test('non-array employeeIds and impossible dates are clear validation errors', async () => {
    const s = await start();
    try {
      const badIds = await s.req('POST', '/api/attendance/bulk', { body: { date: '2027-03-10', employeeIds: 'abc', status: 'P' } });
      assert.equal(badIds.status, 400, JSON.stringify(badIds.json));
      const badDate = await s.req('POST', '/api/attendance/bulk', { body: { date: '2027-99-99', employeeIds: [1], status: 'P' } });
      assert.equal(badDate.status, 400);
    } finally {
      await s.close();
    }
  });
});

describe('A-08 (HTTP): DELETE reverses a direct allocation', () => {
  test('DELETE /api/leave-allocations/:id posts an audited reversal', async () => {
    const s = await start();
    try {
      const dept = (await s.req('POST', '/api/departments', { body: { nameEn: 'Ops' } })).json;
      const emp = (await s.req('POST', '/api/employees', { body: { firstName: 'Eve', lastName: 'W', departmentId: dept.id, joiningDate: '2025-01-01' } })).json;
      const type = (await s.req('POST', '/api/leave-types', { body: { nameEn: 'Annual' } })).json;
      const { allocationId } = (await s.req('POST', '/api/leave-allocations', { body: { employeeId: emp.id, leaveTypeId: type.id, fromDate: '2027-01-01', toDate: '2027-12-31', leaves: 7 } })).json;
      const del = await s.req('DELETE', `/api/leave-allocations/${allocationId}`);
      assert.equal(del.status, 200, JSON.stringify(del.json));
      assert.equal(leave.ledgerBalance(s.ctx.db, emp.id, type.id), 0);
    } finally {
      await s.close();
    }
  });
});

describe('A-17 (HTTP): attendance export is not silently capped at 5,000 rows', () => {
  test('a 5,001-row export contains every row', async () => {
    const s = await start();
    try {
      const emp = peopleService.create(s.ctx.db, { firstName: 'Many', lastName: 'Rows', joiningDate: '2009-01-01' });
      const now = new Date().toISOString();
      const stmt = s.ctx.db.prepare(
        "INSERT INTO attendance (employee_id, att_date, status, source, created_at, updated_at) VALUES (?, ?, 'P', 'Manual', ?, ?)",
      );
      s.ctx.db.exec('BEGIN');
      const day = 86400000;
      for (let i = 0; i < 5001; i++) {
        const d = new Date(Date.UTC(2010, 0, 1) + i * day).toISOString().slice(0, 10);
        stmt.run(emp.id, d, now, now);
      }
      s.ctx.db.exec('COMMIT');
      const res = await fetch(s.base + '/api/export/attendance?format=csv');
      assert.equal(res.status, 200);
      const text = await res.text();
      const lines = text.split('\r\n').filter((l) => l.length > 0);
      assert.equal(lines.length, 5002, 'header + all 5,001 rows');
    } finally {
      await s.close();
    }
  });
});

describe('A-32: preview hostnames are no longer implicitly trusted', () => {
  test('an arbitrary *.e2b.app Host is rejected unless explicitly opted in', async () => {
    const s = await start();
    try {
      const port = s.server.address().port;
      const statusForHost = (host) => new Promise((resolve) => {
        const req = http.request({ host: '127.0.0.1', port, path: '/api/meta', headers: { Host: host } }, (r) => { r.resume(); r.on('end', () => resolve(r.statusCode)); });
        req.end();
      });
      assert.equal(await statusForHost('anything.e2b.app'), 403);
      assert.equal(await statusForHost('evil.example'), 403);
      assert.equal(await statusForHost('localhost'), 200);
    } finally {
      await s.close();
    }
  });
});
