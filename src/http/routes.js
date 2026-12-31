import { bad, notFound, AppError } from '../core/errors.js';
import { hasUsers, createUser, listUsers, updateUser, authenticate, createSession, destroySession, publicUser } from '../services/auth.js';
import { getAllSettings, setSetting, resetDatabase } from '../services/common.js';
import { peopleService } from '../services/people.js';
import * as leave from '../services/leave.js';
import * as att from '../services/attendance.js';
import { monthlySheet, dashboard, insights } from '../services/reports.js';
import { buildCsv, buildExport, normalizeFormat, exportOptions, monthlyTable } from '../services/export.js';
import { seedDemo, hasData } from '../services/seed.js';
import { createBackupBuffer, restoreBackup, saveAutoBackup } from '../services/backup.js';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { parseImportFile, previewEmployees, commitEmployees, previewDepartments, commitDepartments, importTemplate } from '../services/import.js';
import { dayOffService, employeeDayOffs, previewRange } from '../services/dayoffs.js';
import {
  employeeLeaveSettings, upsertEntitlement, removeEntitlement,
  leavePatternService, previewPlannedLeave, scanCompCredits, removeCompCredit,
  applyYearEndCarryOver, yearOfDate,
} from '../services/leavesettings.js';
import { STATUSES } from '../core/statuses.js';
import { isDate } from '../core/dates.js';

const SETTING_KEYS = {
  companyName: 'company_name', timezone: 'timezone', weeklyOff: 'weekly_off', language: 'language', theme: 'theme', accent: 'accent',
  density: 'density', attendanceBackdatedDays: 'attendance_backdated_days', attendanceFutureAllowed: 'attendance_future_allowed', attendanceTrackingStart: 'attendance_tracking_start',
  leaveProhibitSelfApproval: 'leave_prohibit_self_approval', leaveBackdatedDays: 'leave_backdated_days',
  leaveApproverRequired: 'leave_approver_required', employeeSeriesPrefix: 'employee_series_prefix',
  leaveYearStart: 'leave_year_start',
};
const SETTING_STORE = SETTING_KEYS;

export function buildRoutes(ctx) {
  const { db, clock } = ctx;
  const backupDir = ctx.backupDir
    ?? (ctx.dbFile && ctx.dbFile !== ':memory:'
      ? path.join(path.dirname(ctx.dbFile), 'backups')
      : path.join(os.tmpdir(), 'attendance-auto-backups'));
  const routes = [];
  const add = (method, pattern, handler) => {
    const names = [];
    const re = new RegExp('^' + pattern.replace(/:(\w+)/g, (_, n) => { names.push(n); return '([^/]+)'; }) + '$');
    routes.push({ method, re, names, handler });
  };

  // ---- sign-in and users (A-01) ----
  add('GET', '/api/auth/status', (c) => ({
    setupNeeded: !hasUsers(db),
    authRequired: Boolean(ctx.requireAuth) || hasUsers(db),
    authenticated: !!c.user,
    user: c.user ?? null,
  }));
  add('POST', '/api/auth/setup', (c) => {
    if (hasUsers(db)) throw new AppError('FORBIDDEN', 'An administrator account already exists', 403);
    const user = createUser(db, { username: c.body?.username, password: c.body?.password, role: 'admin' });
    return { ...user, sessionCookie: createSession(db, user.id) };
  });
  add('POST', '/api/auth/login', (c) => {
    const row = authenticate(db, c.body?.username, c.body?.password);
    if (!row) throw new AppError('UNAUTHORIZED', 'Invalid username or password', 401);
    return { ...publicUser(row), sessionCookie: createSession(db, row.id) };
  });
  add('POST', '/api/auth/logout', (c) => {
    destroySession(db, c.sessionToken);
    return { ok: true, clearSession: true };
  });
  add('GET', '/api/users', () => listUsers(db));
  add('POST', '/api/users', (c) => createUser(db, {
    username: c.body?.username, password: c.body?.password, role: c.body?.role, employeeId: c.body?.employeeId,
  }));
  add('PUT', '/api/users/:id', (c) => updateUser(db, c.params.id, c.body ?? {}));

  // ---- settings and meta ----
  add('GET', '/api/settings', () => getAllSettings(db));
  add('PUT', '/api/settings', ({ body }) => {
    db.exec('BEGIN IMMEDIATE');
    try {
      for (const [k, v] of Object.entries(body)) {
        const key = SETTING_STORE[k];
        if (!key) throw bad(`Unknown setting: ${k}`);
        if (key === 'weekly_off') {
          const days = (Array.isArray(v) ? v : []).map(Number).filter((n) => Number.isInteger(n) && n >= 0 && n <= 6);
          setSetting(db, key, JSON.stringify([...new Set(days)].sort()));
        } else if (key === 'timezone') {
          try { new Intl.DateTimeFormat('en', { timeZone: String(v) }); } catch { throw bad('Unknown time zone'); }
          setSetting(db, key, String(v));
        } else if (key === 'theme' && !['light', 'dark', 'auto'].includes(v)) {
          throw bad('Theme must be light, dark or auto');
        } else if (key === 'language' && !['en', 'ar'].includes(v)) {
          throw bad('Language must be en or ar');
        } else if (key === 'density' && !['comfortable', 'compact'].includes(v)) {
          throw bad('Density must be comfortable or compact');
        } else if (key === 'accent' && !/^#[0-9a-fA-F]{6}$/.test(String(v))) {
          throw bad('Accent must be a hex colour like #2563eb');
        } else if (key === 'attendance_tracking_start' && String(v ?? '') !== '' && !isDate(String(v))) {
          throw bad('Tracking start must be a real date (YYYY-MM-DD) or blank');
        } else if (key === 'leave_year_start') {
          const m = String(v ?? '').match(/^(\d{2})-(\d{2})$/);
          if (!m || !isDate(`2024-${m[1]}-${m[2]}`)) throw bad('Leave year start must be a real month-day (MM-DD)');
          setSetting(db, key, `${m[1]}-${m[2]}`);
        } else if (['attendance_backdated_days'].includes(key) && (String(v) !== '' && !(Number(v) >= 0))) {
          throw bad('Enter a number of days or leave blank');
        } else if (key === 'leave_backdated_days' && String(v) !== '' && !(Number(v) >= 0)) {
          throw bad('Enter a number of days or leave blank');
        } else {
          setSetting(db, key, typeof v === 'boolean' ? (v ? '1' : '0') : String(v ?? ''));
        }
      }
      db.exec('COMMIT');
    } catch (e) { db.exec('ROLLBACK'); throw e; }
    return getAllSettings(db);
  });

  add('GET', '/api/meta', () => ({
    departments: peopleService.listDepartments(db),
    leaveTypes: leave.leaveTypeService.list(db),
    policies: leave.policyService.list(db),
    statuses: STATUSES,
    employees: db.prepare(`SELECT id, employee_number, title, first_name, middle_name, last_name, family_name,
      replace(replace(trim(first_name || ' ' || middle_name || ' ' || last_name || ' ' || family_name), '  ', ' '), '  ', ' ') AS full_name,
      COALESCE(NULLIF(full_name_ar, ''), replace(replace(trim(first_name || ' ' || middle_name || ' ' || last_name || ' ' || family_name), '  ', ' '), '  ', ' ')) AS full_name_ar,
      marital_status, department_id, status, leave_approver_id FROM employees ORDER BY first_name, last_name`).all(),
    today: clock.today(),
    hasData: hasData(db),
  }));

  add('POST', '/api/demo', () => {
    if (hasData(db)) throw bad('Demo data can only be loaded into an empty database');
    return seedDemo(db, clock);
  });

  // Erases every record in the database. Guarded server-side: the request body
  // must carry { confirmation: 'DELETE' } (the settings UI asks the user to type it).
  // Restorable backup (VACUUM INTO) and validated restore (audit D43).
  add('GET', '/api/settings/backup', () => ({
    file: true,
    filename: `attendance-backup-${clock.today()}.sqlite`,
    contentType: 'application/vnd.sqlite3',
    body: createBackupBuffer(db),
  }));
  add('POST', '/api/settings/restore', ({ body }) => {
    const b64 = String(body?.dataBase64 ?? '');
    if (!b64 || b64.length > 34_000_000 || !/^[A-Za-z0-9+/=\s]+$/.test(b64)) throw bad('Choose a valid backup file');
    const result = restoreBackup(db, Buffer.from(b64.replace(/\s/g, ''), 'base64'), body?.confirmation, { backupDir });
    console.warn(`[settings] Database restored from backup: ${result.restoredTables} tables`);
    return result;
  });

  add('POST', '/api/settings/reset-database', ({ body }) => {
    if (body?.confirmation !== 'DELETE') return resetDatabase(db, body?.confirmation); // throws the standard message
    const autoBackup = saveAutoBackup(db, backupDir, 'pre-reset');
    const result = resetDatabase(db, body.confirmation);
    console.warn(`[settings] Recovery backup saved (${autoBackup}) before database erase`);
    console.warn(`[settings] Database erased from Settings: ${result.tables} tables cleared`);
    return { ...result, autoBackup };
  });

  // ---- dashboard ----
  add('GET', '/api/dashboard', () => dashboard(db, clock));
  add('GET', '/api/reports/insights', () => insights(db, clock));

  // ---- employees ----
  add('GET', '/api/employees', (c) => peopleService.list(db, c.query));
  add('POST', '/api/employees', (c) => peopleService.create(db, c.body));
  add('POST', '/api/employees/bulk-update', (c) => peopleService.bulkUpdate(db, c.body?.ids, c.body?.set));
  add('GET', '/api/employees/:id', (c) => peopleService.get(db, c.params.id));
  add('GET', '/api/employees/:id/profile', (c) => ({
    ...peopleService.profile(db, c.params.id),
    leaveSummary: leave.leaveSummary(db, c.params.id),
    attendanceSummary: att.presentDayCounts(db, clock, c.params.id, {}),
    ledger: leave.ledgerRows(db, { employeeId: c.params.id }).slice(0, 200),
  }));
  add('PUT', '/api/employees/:id', (c) => peopleService.update(db, c.params.id, c.body));
  add('DELETE', '/api/employees/:id', (c) => peopleService.remove(db, c.params.id));
  add('GET', '/api/employees/:id/leave-summary', (c) => leave.leaveSummary(db, c.params.id));

  // ---- organisation masters ----
  add('GET', '/api/departments', () => peopleService.listDepartments(db));
  add('POST', '/api/departments', (c) => peopleService.createDepartment(db, c.body));
  add('PUT', '/api/departments/:id', (c) => peopleService.updateDepartment(db, c.params.id, c.body));
  add('DELETE', '/api/departments/:id', (c) => peopleService.removeDepartment(db, c.params.id));

  // ---- advanced import (CSV/XLSX upload -> mapping -> preview -> commit) ----
  add('POST', '/api/import/parse', async (c) => parseImportFile(
    Buffer.from(String(c.body?.dataBase64 ?? '').replace(/\s/g, ''), 'base64'),
    String(c.body?.fileName ?? ''),
    String(c.body?.dataset ?? ''),
  ));
  add('GET', '/api/import/:dataset/template', (c) => importTemplate(c.params.dataset, clock.today()));
  add('POST', '/api/import/employees/preview', (c) => previewEmployees(db, c.body));
  add('POST', '/api/import/employees/commit', (c) => commitEmployees(db, c.body));
  add('POST', '/api/import/departments/preview', (c) => previewDepartments(db, c.body));
  add('POST', '/api/import/departments/commit', (c) => commitDepartments(db, c.body));

  // ---- recurring employee day-offs ----
  add('GET', '/api/employees/:id/day-offs', (c) => employeeDayOffs(db, clock, c.params.id));
  add('POST', '/api/employees/:id/day-offs', (c) => dayOffService.create(db, c.params.id, c.body));
  add('PUT', '/api/employees/:id/day-offs/:ruleId', (c) => dayOffService.update(db, c.params.id, c.params.ruleId, c.body));
  add('DELETE', '/api/employees/:id/day-offs/:ruleId', (c) => dayOffService.remove(db, c.params.id, c.params.ruleId));
  add('GET', '/api/employees/:id/day-offs/preview', (c) => previewRange(db, c.params.id, c.query.from, c.query.to));

  // ---- per-employee leave settings: entitlements, planned-leave patterns, compensatory credits ----
  add('GET', '/api/employees/:id/leave-settings', (c) => employeeLeaveSettings(db, clock, c.params.id));
  add('PUT', '/api/employees/:id/leave-settings/entitlements', (c) => upsertEntitlement(db, clock, c.params.id, c.body.leaveTypeId, c.body));
  add('DELETE', '/api/employees/:id/leave-settings/entitlements/:entitlementId', (c) => removeEntitlement(db, clock, c.params.id, c.params.entitlementId));
  add('GET', '/api/employees/:id/leave-settings/patterns/preview', (c) => previewPlannedLeave(db, c.params.id, c.query.from, c.query.to));
  add('POST', '/api/employees/:id/leave-settings/patterns', (c) => leavePatternService.create(db, clock, c.params.id, c.body));
  add('PUT', '/api/employees/:id/leave-settings/patterns/:patternId', (c) => leavePatternService.update(db, clock, c.params.id, c.params.patternId, c.body));
  add('DELETE', '/api/employees/:id/leave-settings/patterns/:patternId', (c) => leavePatternService.remove(db, clock, c.params.id, c.params.patternId));
  add('POST', '/api/employees/:id/leave-settings/comp-scan', (c) => scanCompCredits(db, clock, c.params.id, c.body ?? {}));
  add('DELETE', '/api/employees/:id/leave-settings/credits/:creditId', (c) => removeCompCredit(db, clock, c.params.id, c.params.creditId));

  // ---- attendance ----
  add('GET', '/api/attendance', (c) => att.listAttendance(db, c.query));
  add('POST', '/api/attendance', (c) => att.markAttendance(db, clock, c.body));
  add('POST', '/api/attendance/bulk', (c) => att.markBulk(db, clock, c.body));
  add('POST', '/api/attendance/range-preview', (c) => att.previewAttendanceRange(db, clock, c.body));
  add('POST', '/api/attendance/range', (c) => att.markAttendanceRange(db, clock, c.body));
  add('PUT', '/api/attendance/:id', (c) => att.updateAttendance(db, clock, c.params.id, c.body));
  add('DELETE', '/api/attendance/:id', (c) => att.deleteAttendance(db, c.params.id, clock));
  add('GET', '/api/attendance-tool', (c) => att.attendanceTool(db, clock, c.query));
  add('GET', '/api/attendance/daily', (c) => att.dailyStatus(db, clock, c.query.date));
  add('POST', '/api/attendance/missing-alerts', (c) => att.sendMissingAlerts(db, clock, c.body?.date));
  add('POST', '/api/attendance-tool/mark', (c) => att.markBulk(db, clock, c.body));
  add('GET', '/api/reports/monthly', (c) => monthlySheet(db, clock, c.query));

  // ---- leave masters ----
  add('GET', '/api/leave-types', () => leave.leaveTypeService.list(db));
  add('POST', '/api/leave-types', (c) => leave.leaveTypeService.create(db, c.body));
  add('PUT', '/api/leave-types/:id', (c) => leave.leaveTypeService.update(db, c.params.id, c.body));
  add('DELETE', '/api/leave-types/:id', (c) => leave.leaveTypeService.remove(db, c.params.id));
  add('GET', '/api/leave-policies', () => leave.policyService.list(db));
  add('POST', '/api/leave-policies', (c) => leave.policyService.create(db, clock, c.body));
  add('GET', '/api/leave-policies/:id', (c) => leave.policyService.get(db, c.params.id));
  add('PUT', '/api/leave-policies/:id', (c) => leave.policyService.update(db, clock, c.params.id, c.body));
  add('POST', '/api/leave-policies/:id/submit', (c) => leave.policyService.submit(db, clock, c.params.id));
  add('DELETE', '/api/leave-policies/:id', (c) => leave.policyService.remove(db, c.params.id));
  add('GET', '/api/leave-block-list', () => leave.blockListService.list(db));
  add('POST', '/api/leave-block-list', (c) => leave.blockListService.create(db, c.body));
  add('DELETE', '/api/leave-block-list/:id', (c) => leave.blockListService.remove(db, c.params.id));

  // ---- allocation ----
  add('GET', '/api/leave-policy-assignments', () => leave.listAssignments(db));
  add('POST', '/api/leave-policy-assignments', (c) => leave.assignPolicy(db, clock, c.body));
  add('POST', '/api/leave-policy-assignments/:id/cancel', (c) => leave.cancelPolicyAssignment(db, clock, c.params.id));
  add('POST', '/api/leave-allocations', (c) => leave.createAllocation(db, clock, c.body));
  add('DELETE', '/api/leave-allocations/:id', (c) => leave.reverseAllocation(db, clock, c.params.id));
  // Manual year-end rollover (A-07): expires unused balances past the carry-over
  // cap and carries the capped remainder into the next leave year. Idempotent.
  add('POST', '/api/reports/year-end-carryover', (c) => ({
    year: Number(c.body?.year) || yearOfDate(db, clock.today()) - 1,
    results: applyYearEndCarryOver(db, clock, Number(c.body?.year) || yearOfDate(db, clock.today()) - 1),
  }));
  add('POST', '/api/leave-bulk/preview', (c) => leave.bulkPreview(db, c.body));
  add('POST', '/api/leave-bulk/commit', (c) => leave.bulkCommit(db, clock, c.body));

  // ---- applications ----
  add('GET', '/api/leave-applications', (c) => leave.listApplications(db, c.query));
  add('POST', '/api/leave-applications/validate', (c) => {
    const v = leave.validateApplication(db, clock, c.body, 'submit');
    return { errors: v.errors, warnings: v.warnings, days: v.calc?.days ?? 0, breakdown: v.calc?.breakdown ?? [],
      balanceBefore: v.balanceBefore ?? 0, pending: v.pending ?? 0, balanceAfter: v.balanceAfter ?? 0, approverId: v.approverId ?? null };
  });
  add('POST', '/api/leave-applications', (c) => leave.submitLeave(db, clock, c.body));
  // A-01: when the signed-in user is linked to an employee, that employee is the
  // approver — a caller-supplied approverId is ignored. The account name is
  // recorded in the audit trail either way.
  add('POST', '/api/leave-applications/:id/approve', (c) => leave.approveLeave(db, clock, c.params.id, {
    approverId: c.user?.employeeId ?? c.body?.approverId,
    note: c.body?.note ?? '',
    actor: c.user?.username ?? null,
  }));
  add('POST', '/api/leave-applications/:id/reject', (c) => leave.rejectLeave(db, clock, c.params.id, {
    approverId: c.user?.employeeId ?? c.body?.approverId,
    note: c.body?.note ?? '',
    actor: c.user?.username ?? null,
  }));
  add('POST', '/api/leave-applications/:id/cancel', (c) => leave.cancelLeave(db, clock, c.params.id, c.body));
  add('GET', '/api/leave-ledger', (c) => leave.ledgerRows(db, c.query));
  add('GET', '/api/outbox', () => db.prepare('SELECT * FROM email_outbox ORDER BY id DESC LIMIT 200').all());
  add('GET', '/api/notifications', () => db.prepare('SELECT * FROM notifications ORDER BY id DESC LIMIT 100').all());
  add('POST', '/api/notifications/read-all', () => { db.prepare('UPDATE notifications SET is_read = 1 WHERE is_read = 0').run(); return { ok: true }; });
  add('POST', '/api/notifications/:id/read', (c) => { db.prepare('UPDATE notifications SET is_read = 1 WHERE id = ?').run(Number(c.params.id)); return { ok: true }; });
  add('GET', '/api/audit/:entity/:id', (c) => db.prepare('SELECT * FROM audit_log WHERE entity = ? AND entity_id = ? ORDER BY id DESC LIMIT 200').all(c.params.entity, c.params.id));

  // ---- CSV exports (respect the same filters as the list views) ----
  add('GET', '/api/export/monthly', async (c) => {
    const sheet = monthlySheet(db, clock, c.query);
    const format = normalizeFormat(c.query.format);
    const opts = exportOptions(c.query);
    const today = clock.today();
    if (format === 'csv') {
      const ar = opts.lang === 'ar';
      const cols = [
        { label: ar ? 'الرقم الوظيفي' : 'Employee ID', value: (r) => r.employee_number },
        { label: ar ? 'اللقب' : 'Title', value: (r) => r.title ?? '' },
        { label: ar ? 'الاسم' : 'Name', value: (r) => r.name },
      ];
      sheet.days.forEach((d, i) => cols.push({ label: d.date, value: (r) => r.cells[i].code }));
      return {
        csv: true, filename: `monthly-${sheet.month}.csv`,
        body: buildCsv({ columns: cols.map((x) => ({ label: x.label })), rows: sheet.rows.map((r) => cols.map((x) => x.value(r))), opts, today }),
      };
    }
    const empInfo = new Map(db.prepare('SELECT id, title, first_name, middle_name, last_name, family_name FROM employees').all().map((e) => [e.id, {
      title: e.title ?? '',
      name: `${e.first_name} ${e.middle_name}`.trim(),
      surname: `${e.last_name} ${e.family_name}`.trim(),
    }]));
    const built = await buildExport(format, {
      ...monthlyTable(sheet, empInfo, opts.lang), opts, today, title: `Monthly Attendance ${sheet.month}`, rtl: true, noFilter: true,
    });
    return { file: true, filename: `monthly-${sheet.month}.${built.ext}`, contentType: built.contentType, body: built.body };
  });
  add('GET', '/api/export/:resource', async (c) => {
    const { resource } = c.params;
    const f = c.query;
    const cols = {
      employees: [
        { labelEn: 'Employee ID', labelAr: 'الرقم الوظيفي', value: 'employee_number' },
        { labelEn: 'Title', labelAr: 'اللقب', value: 'title' },
        { labelEn: 'Name', labelAr: 'الاسم', value: 'full_name' }, { labelEn: 'Name (AR)', labelAr: 'الاسم بالعربية', value: 'full_name_ar' },
        { labelEn: 'Department', labelAr: 'القسم', value: 'department_en' },
        { labelEn: 'Status', labelAr: 'الحالة', value: 'status' }, { labelEn: 'Marital status', labelAr: 'الحالة الاجتماعية', value: 'marital_status' }, { labelEn: 'Joining date', labelAr: 'تاريخ التعيين', value: 'joining_date' }, { labelEn: 'Email', labelAr: 'البريد الإلكتروني', value: 'email' }, { labelEn: 'Phone', labelAr: 'الهاتف', value: 'phone' },
      ],
      attendance: [
        { labelEn: 'Date', labelAr: 'التاريخ', value: 'att_date' }, { labelEn: 'Employee ID', labelAr: 'الرقم الوظيفي', value: 'employee_number' },
        { labelEn: 'Title', labelAr: 'اللقب', value: 'title' },
        { labelEn: 'Employee', labelAr: 'الموظف', value: 'employee_name' },
        { labelEn: 'Department', labelAr: 'القسم', value: 'department_en' }, { labelEn: 'Status', labelAr: 'الحالة', value: 'status' },
        { labelEn: 'Status name', labelAr: 'اسم الحالة', value: (r, ar) => STATUSES.find((s) => s.code === r.status)?.[ar ? 'ar' : 'en'] ?? r.status },
        { labelEn: 'Leave type', labelAr: 'نوع الإجازة', value: 'leave_type_en' }, { labelEn: 'Late', labelAr: 'تأخير', value: (r, ar) => (r.late_entry ? (ar ? 'نعم' : 'Yes') : '') }, { labelEn: 'Early exit', labelAr: 'انصراف مبكر', value: (r, ar) => (r.early_exit ? (ar ? 'نعم' : 'Yes') : '') }, { labelEn: 'Source', labelAr: 'المصدر', value: 'source' },
      ],
      'leave-applications': [
        { labelEn: 'ID', labelAr: 'الرقم', value: 'id' }, { labelEn: 'Employee ID', labelAr: 'الرقم الوظيفي', value: 'employee_number' },
        { labelEn: 'Title', labelAr: 'اللقب', value: 'title' },
        { labelEn: 'Employee', labelAr: 'الموظف', value: 'employee_name' },
        { labelEn: 'Leave type', labelAr: 'نوع الإجازة', value: 'type_en' }, { labelEn: 'From', labelAr: 'من', value: 'from_date' }, { labelEn: 'To', labelAr: 'إلى', value: 'to_date' },
        { labelEn: 'Half day', labelAr: 'نصف يوم', value: (r) => (r.half_day ? r.half_day_date : '') }, { labelEn: 'Days', labelAr: 'الأيام', value: 'total_days' },
        { labelEn: 'Status', labelAr: 'الحالة', value: 'status' }, { labelEn: 'Approver', labelAr: 'المعتمِد', value: 'approver_name' }, { labelEn: 'Reason', labelAr: 'السبب', value: 'reason' },
      ],
      ledger: [
        { labelEn: 'ID', labelAr: 'الرقم', value: 'id' }, { labelEn: 'Employee ID', labelAr: 'الرقم الوظيفي', value: 'employee_number' },
        { labelEn: 'Title', labelAr: 'اللقب', value: 'title' },
        { labelEn: 'Employee', labelAr: 'الموظف', value: 'employee_name' },
        { labelEn: 'Leave type', labelAr: 'نوع الإجازة', value: 'type_en' }, { labelEn: 'From', labelAr: 'من', value: 'from_date' }, { labelEn: 'To', labelAr: 'إلى', value: 'to_date' },
        { labelEn: 'Leaves', labelAr: 'أيام الإجازة', value: 'leaves' }, { labelEn: 'Transaction', labelAr: 'نوع الحركة', value: 'transaction_type' }, { labelEn: 'Running balance', labelAr: 'الرصيد المتراكم', value: 'running_balance' },
      ],
    };
    if (!cols[resource]) throw notFound('Unknown export');
    const format = normalizeFormat(f.format);
    const opts = exportOptions(f);
    const today = clock.today();
    let rows;
    if (resource === 'employees') rows = peopleService.list(db, { ...f, limit: 0 }).rows;
    else if (resource === 'attendance') rows = att.listAttendance(db, { ...f, limit: 0 });
    else if (resource === 'leave-applications') rows = leave.listApplications(db, { ...f, limit: 0 });
    else rows = leave.ledgerRows(db, { ...f, limit: 0 });
    const ar = opts.lang === 'ar';
    const table = {
      columns: cols[resource].map((x) => ({ label: ar ? x.labelAr : x.labelEn })),
      rows: rows.map((r) => cols[resource].map((x) => (typeof x.value === 'function' ? x.value(r, ar) : (r[x.value] ?? '')))),
      opts, today, title: resource,
    };
    if (format === 'csv') return { csv: true, filename: `${resource}-${today}.csv`, body: buildCsv(table) };
    const built = await buildExport(format, table);
    return { file: true, filename: `${resource}-${today}.${built.ext}`, contentType: built.contentType, body: built.body };
  });
  // Generic one-off tables: the on-screen table export posts its visible/selected rows here.
  add('POST', '/api/export/table', async (c) => {
    const b = c.body ?? {};
    const format = normalizeFormat(b.format);
    const columnsRaw = Array.isArray(b.columns) ? b.columns : [];
    const rowsRaw = Array.isArray(b.rows) ? b.rows : [];
    if (!columnsRaw.length || columnsRaw.length > 100) throw bad('A table with between 1 and 100 columns is required');
    if (rowsRaw.length > 10000) throw bad('Too many rows to export');
    const scalar = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : String(v ?? '').slice(0, 1000));
    const table = {
      columns: columnsRaw.map((label) => ({ label: String(label ?? '').slice(0, 200) })),
      rows: rowsRaw.map((r) => columnsRaw.map((_, i) => scalar(Array.isArray(r) ? r[i] : ''))),
      opts: exportOptions(b),
      today: clock.today(),
      title: String(b.line2 || 'Table').slice(0, 80),
    };
    if (format === 'csv') return { csv: true, filename: `table-${table.today}.csv`, body: buildCsv(table) };
    const built = await buildExport(format, table);
    return { file: true, filename: `table-${table.today}.${built.ext}`, contentType: built.contentType, body: built.body };
  });
  return routes;
}

export function dispatch(routes, method, pathname, query, body, user = null, sessionToken = null) {
  for (const r of routes) {
    if (r.method !== method) continue;
    const m = r.re.exec(pathname);
    if (!m) continue;
    let params;
    try {
      params = Object.fromEntries(r.names.map((n, i) => [n, decodeURIComponent(m[i + 1])]));
    } catch {
      throw bad('Malformed URL'); // A-19: bad %-encoding is a 400, not a 500
    }
    return r.handler({ params, query, body, user, sessionToken });
  }
  return undefined;
}

