import { transaction, audit, getSetting } from './common.js';
import { isDate, addDays } from '../core/dates.js';
import { bad, conflict, notFound, AppError } from '../core/errors.js';
import { getEmployee, nonWorkingReason, ACTIVE_EMPLOYEE } from './leave.js';

export const MANUAL_STATUSES = ['Present', 'Absent', 'Half Day', 'Work From Home'];
export const REMAINING_STATUSES = ['Present', 'Absent', 'Work From Home'];

/** Blocking date rules: future dates, backdating limit, employment dates. */
function checkDate(db, clock, emp, date) {
  if (!isDate(date)) throw bad('Enter a valid date');
  const today = clock.today();
  if (date > today && getSetting(db, 'attendance_future_allowed') !== '1') throw bad('Attendance cannot be marked for a future date');
  const limit = Number(getSetting(db, 'attendance_backdated_days') ?? '31');
  if (limit >= 0 && date < addDays(today, -limit)) throw bad(`Attendance can be marked at most ${limit} days back`);
  if (date < emp.joining_date) throw bad(`${emp.first_name} had not joined on ${date}`);
  if (emp.relieving_date && date > emp.relieving_date) throw bad(`${emp.first_name} had left by ${date}`);
}

function approvedLeaveOn(db, employeeId, date) {
  return db
    .prepare(`SELECT id, from_date, to_date FROM leave_applications WHERE employee_id = ? AND status = 'Approved' AND from_date <= ? AND to_date >= ? LIMIT 1`)
    .get(employeeId, date, date);
}

const WARN_TEXT = {
  holiday: 'This is a holiday in the employee\'s holiday list.',
  weekly_off: 'This is a weekly off for the employee.',
};

function insertAttendance(db, clock, emp, input) {
  const now = clock.now();
  const r = db.prepare(
    `INSERT INTO attendance (employee_id, att_date, status, remaining_half_status, in_time, out_time, working_hours,
       late_entry, early_exit, notes, source, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(emp.id, input.date, input.status, input.remainingStatus ?? null, input.inTime ?? null, input.outTime ?? null,
    Number(input.workingHours) || 0, input.lateEntry ? 1 : 0, input.earlyExit ? 1 : 0, String(input.notes ?? '').slice(0, 300),
    input.source ?? 'Manual', now, now);
  const id = Number(r.lastInsertRowid);
  audit(db, 'attendance', id, 'create', { employee: emp.id, date: input.date, status: input.status });
  return id;
}

/** Single record. Returns warnings for holidays and weekly offs; send confirm:true after the user accepts them. */
export function markAttendance(db, clock, input) {
  return transaction(db, () => {
    const emp = getEmployee(db, input.employeeId);
    if (!ACTIVE_EMPLOYEE.includes(emp.status)) throw bad(`${emp.first_name} is ${emp.status}`);
    checkDate(db, clock, emp, input.date);
    if (!MANUAL_STATUSES.includes(input.status)) throw bad('Choose Present, Absent, Half Day or Work From Home. Leave is recorded through leave applications.');
    const leave = approvedLeaveOn(db, emp.id, input.date);
    if (leave) throw conflict(`${emp.first_name} is on approved leave (#${leave.id}) on this date. Cancel the leave first.`);
    if (db.prepare('SELECT id, status FROM attendance WHERE employee_id = ? AND att_date = ?').get(emp.id, input.date)) {
      throw conflict(`Attendance already exists for ${input.date}. Edit that record instead.`);
    }
    const warnings = [];
    const reason = nonWorkingReason(db, emp, input.date);
    if (reason) warnings.push(WARN_TEXT[reason]);
    if (warnings.length && !input.confirm) throw new AppError('WARNINGS', 'Confirm the warnings to continue', 409, warnings);
    const id = insertAttendance(db, clock, emp, input);
    return { id, warnings };
  });
}

/**
 * Bulk marking for the Attendance Tool. Skips inactive employees, approved leave, holidays and weekly offs, and existing records,
 * and returns the reason for every skipped employee. Half-day mode fills the unresolved half of an existing Half Day record.
 */
export function markBulk(db, clock, { date, employeeIds, status, lateEntry, earlyExit, mode = 'new' }) {
  return transaction(db, () => {
    if (!isDate(date)) throw bad('Choose a date');
    const ids = [...new Set((employeeIds ?? []).map(Number))];
    if (!ids.length) throw bad('Select at least one employee');
    const results = { created: [], updated: [], skipped: [] };
    for (const id of ids) {
      const emp = db.prepare('SELECT * FROM employees WHERE id = ?').get(id);
      if (!emp) { results.skipped.push({ employeeId: id, reason: 'Employee not found' }); continue; }
      const name = `${emp.first_name} ${emp.last_name}`.trim();
      if (!ACTIVE_EMPLOYEE.includes(emp.status)) { results.skipped.push({ employeeId: id, name, reason: `Status is ${emp.status}` }); continue; }
      if (date < emp.joining_date || (emp.relieving_date && date > emp.relieving_date)) { results.skipped.push({ employeeId: id, name, reason: 'Outside employment dates' }); continue; }
      const existing = db.prepare('SELECT * FROM attendance WHERE employee_id = ? AND att_date = ?').get(emp.id, date);
      if (mode === 'halfday') {
        if (!existing || existing.status !== 'Half Day' || existing.remaining_half_status) {
          results.skipped.push({ employeeId: id, name, reason: 'No unresolved half day on this date' });
          continue;
        }
        if (!REMAINING_STATUSES.includes(status)) throw bad('Choose Present, Absent or Work From Home for the remaining half');
        db.prepare('UPDATE attendance SET remaining_half_status = ?, updated_at = ? WHERE id = ?').run(status, clock.now(), existing.id);
        results.updated.push({ employeeId: id, name, attendanceId: existing.id });
        continue;
      }
      if (approvedLeaveOn(db, emp.id, date)) { results.skipped.push({ employeeId: id, name, reason: 'On approved leave' }); continue; }
      const reason = nonWorkingReason(db, emp, date);
      if (reason) { results.skipped.push({ employeeId: id, name, reason: reason === 'holiday' ? 'Holiday' : 'Weekly off' }); continue; }
      if (existing) { results.skipped.push({ employeeId: id, name, reason: 'Already marked' }); continue; }
      if (!MANUAL_STATUSES.includes(status)) throw bad('Choose a valid status');
      checkDate(db, clock, emp, date);
      const newId = insertAttendance(db, clock, emp, { date, status, lateEntry, earlyExit, source: 'Tool' });
      results.created.push({ employeeId: id, name, attendanceId: newId });
    }
    return results;
  });
}

/**
 * Attendance Tool data: employees with no record, employees with an unresolved half day, marked employees, and skipped employees with reasons.
 */
export function attendanceTool(db, clock, f) {
  const date = f.date;
  if (!isDate(date)) throw bad('Choose a date');
  const where = [];
  const args = [];
  const status = f.status ?? 'Active';
  if (status !== 'all') { where.push('e.status = ?'); args.push(status); }
  for (const [key, col] of [['departmentId', 'department_id'], ['branchId', 'branch_id'], ['designationId', 'designation_id']]) {
    if (f[key]) { where.push(`e.${col} = ?`); args.push(Number(f[key])); }
  }
  if (f.q) { where.push('(e.employee_number LIKE ? OR e.first_name LIKE ? OR e.last_name LIKE ?)'); args.push(`%${f.q}%`, `%${f.q}%`, `%${f.q}%`); }
  const emps = db.prepare(
    `SELECT e.*, d.name_en AS department_en, d.name_ar AS department_ar FROM employees e
     LEFT JOIN departments d ON d.id = e.department_id
     ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY e.employee_number`,
  ).all(...args);
  const groups = { noAttendance: [], halfDayPending: [], marked: [], skipped: [] };
  for (const e of emps) {
    const name = `${e.first_name} ${e.last_name}`.trim();
    const base = { id: e.id, employee_number: e.employee_number, name, department: e.department_en ?? '' };
    if (!ACTIVE_EMPLOYEE.includes(e.status) && status === 'all') { groups.skipped.push({ ...base, reason: `Status is ${e.status}` }); continue; }
    if (date < e.joining_date || (e.relieving_date && date > e.relieving_date)) { groups.skipped.push({ ...base, reason: 'Outside employment dates' }); continue; }
    const att = db.prepare('SELECT * FROM attendance WHERE employee_id = ? AND att_date = ?').get(e.id, date);
    if (att) {
      if (att.status === 'Half Day' && !att.remaining_half_status) {
        groups.halfDayPending.push({ ...base, attendanceId: att.id, status: att.status });
      } else {
        groups.marked.push({ ...base, attendanceId: att.id, status: att.status, remaining: att.remaining_half_status, late: !!att.late_entry, early: !!att.early_exit });
      }
      continue;
    }
    const leave = approvedLeaveOn(db, e.id, date);
    if (leave) { groups.skipped.push({ ...base, reason: `On approved leave (#${leave.id})` }); continue; }
    const reason = nonWorkingReason(db, e, date);
    if (reason) { groups.skipped.push({ ...base, reason: reason === 'holiday' ? 'Holiday' : 'Weekly off' }); continue; }
    groups.noAttendance.push(base);
  }
  return { date, counts: Object.fromEntries(Object.entries(groups).map(([k, v]) => [k, v.length])), ...groups };
}

export function listAttendance(db, f = {}) {
  const where = [];
  const args = [];
  if (f.from) { where.push('a.att_date >= ?'); args.push(f.from); }
  if (f.to) { where.push('a.att_date <= ?'); args.push(f.to); }
  if (f.status && f.status !== 'all') { where.push('a.status = ?'); args.push(f.status); }
  if (f.employeeId) { where.push('a.employee_id = ?'); args.push(Number(f.employeeId)); }
  if (f.departmentId) { where.push('e.department_id = ?'); args.push(Number(f.departmentId)); }
  if (f.source) { where.push('a.source = ?'); args.push(f.source); }
  return db.prepare(
    `SELECT a.*, e.employee_number, e.first_name || ' ' || e.last_name AS employee_name, d.name_en AS department_en,
            t.name_en AS leave_type_en, t.color AS leave_color
     FROM attendance a
     JOIN employees e ON e.id = a.employee_id
     LEFT JOIN departments d ON d.id = e.department_id
     LEFT JOIN leave_types t ON t.id = a.leave_type_id
     ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
     ORDER BY a.att_date DESC, e.employee_number LIMIT 5000`,
  ).all(...args);
}

const EDITABLE = ['status', 'remaining_half_status', 'in_time', 'out_time', 'working_hours', 'late_entry', 'early_exit', 'notes'];

export function updateAttendance(db, clock, id, raw) {
  return transaction(db, () => {
    const cur = db.prepare('SELECT * FROM attendance WHERE id = ?').get(Number(id));
    if (!cur) throw notFound('Attendance record not found');
    if (cur.leave_application_id) throw conflict('This record comes from a leave application. Change it through the leave application.');
    const next = {
      status: raw.status ?? cur.status,
      remaining_half_status: raw.remainingStatus !== undefined ? raw.remainingStatus || null : cur.remaining_half_status,
      in_time: raw.inTime !== undefined ? raw.inTime || null : cur.in_time,
      out_time: raw.outTime !== undefined ? raw.outTime || null : cur.out_time,
      working_hours: raw.workingHours !== undefined ? Number(raw.workingHours) || 0 : cur.working_hours,
      late_entry: raw.lateEntry !== undefined ? (raw.lateEntry ? 1 : 0) : cur.late_entry,
      early_exit: raw.earlyExit !== undefined ? (raw.earlyExit ? 1 : 0) : cur.early_exit,
      notes: raw.notes !== undefined ? String(raw.notes).slice(0, 300) : cur.notes,
    };
    if (!['Present', 'Absent', 'Half Day', 'Work From Home'].includes(next.status)) throw bad('Invalid status for a manual edit');
    if (next.remaining_half_status && next.status !== 'Half Day') throw bad('A remaining half applies only to Half Day records');
    db.prepare(
      `UPDATE attendance SET ${EDITABLE.map((c) => `${c} = ?`).join(', ')}, updated_at = ? WHERE id = ?`,
    ).run(...EDITABLE.map((c) => next[c]), clock.now(), cur.id);
    const changed = EDITABLE.filter((c) => String(next[c] ?? '') !== String(cur[c] ?? ''));
    if (changed.length) audit(db, 'attendance', cur.id, 'update', { changed });
    return db.prepare('SELECT * FROM attendance WHERE id = ?').get(cur.id);
  });
}

export function deleteAttendance(db, id) {
  return transaction(db, () => {
    const cur = db.prepare('SELECT * FROM attendance WHERE id = ?').get(Number(id));
    if (!cur) throw notFound('Attendance record not found');
    if (cur.leave_application_id) throw conflict('This record comes from a leave application. Cancel the leave to remove it.');
    db.prepare('DELETE FROM attendance WHERE id = ?').run(cur.id);
    audit(db, 'attendance', cur.id, 'delete', { status: cur.status, date: cur.att_date });
    return { ok: true };
  });
}
