import { transaction, audit, getSetting, trackingStart, notify } from './common.js';
import { isDate, addDays, daysBetween, weekday, dateRange, monthRange } from '../core/dates.js';
import { bad, conflict, notFound, AppError } from '../core/errors.js';
import { getEmployee, nonWorkingReason, weekendFor, ACTIVE_EMPLOYEE } from './leave.js';
import { matchingRule, listRules, rulesByEmployee } from './dayoffs.js';
import { fullName } from './people.js';
import { CODES, MANUAL_CODES, PRESENT_CODES, isManualCode, statusLabel } from '../core/statuses.js';
import { normalizeSearch } from '../core/text.js';

export const MANUAL_STATUSES = MANUAL_CODES;
export const REMAINING_CODES = CODES;

/** Blocking date rules: future dates, backdating limit, employment dates. */
function checkDate(db, clock, emp, date) {
  if (!isDate(date)) throw bad('Enter a valid date');
  const today = clock.today();
  if (date > today && getSetting(db, 'attendance_future_allowed') !== '1') throw bad('Attendance cannot be marked for a future date');
  const rawLimit = getSetting(db, 'attendance_backdated_days');
  if (rawLimit !== null && rawLimit !== '') {
    const limit = Number(rawLimit);
    if (Number.isFinite(limit) && limit >= 0 && date < addDays(today, -limit)) throw bad(`Attendance can be marked at most ${limit} days back`);
  }
  if (date < emp.joining_date) throw bad(`${emp.first_name} had not joined on ${date}`);
  if (emp.relieving_date && date > emp.relieving_date) throw bad(`${emp.first_name} had left by ${date}`);
}

function approvedLeaveOn(db, employeeId, date) {
  return db
    .prepare(`SELECT id, from_date, to_date FROM leave_applications WHERE employee_id = ? AND status = 'Approved' AND from_date <= ? AND to_date >= ? LIMIT 1`)
    .get(employeeId, date, date);
}

const WARN_TEXT = {
  weekly_off: 'This is a weekly off.',
  employee_off: 'This is the employee’s recurring day off.',
};

const CHOOSE_STATUS = 'Choose a status code (P, L, A, FP, HA, HP, S, TA or TC). Leave (LV) is recorded through leave applications.';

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

/** Single record. Returns a warning for weekly offs; send confirm:true after the user accepts it. */
export function markAttendance(db, clock, input) {
  return transaction(db, () => {
    const emp = getEmployee(db, input.employeeId);
    if (!ACTIVE_EMPLOYEE.includes(emp.status)) throw bad(`${emp.first_name} is ${emp.status}`);
    checkDate(db, clock, emp, input.date);
    if (!isManualCode(input.status)) throw bad(CHOOSE_STATUS);
    if (input.remainingStatus && !CODES.includes(input.remainingStatus)) throw bad('Invalid remaining-half status code');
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
 * Bulk marking for the Attendance Tool. Skips inactive employees, approved leave,
 * weekly offs, and existing records, and returns the reason for every
 * skipped employee. Existing records are never overwritten.
 */
export function markBulk(db, clock, { date, employeeIds, status, lateEntry, earlyExit, mode = 'new' }) {
  return transaction(db, () => {
    if (!isDate(date)) throw bad('Choose a date');
    if (mode && mode !== 'new') throw bad('Invalid marking mode');
    if (!isManualCode(status)) throw bad(CHOOSE_STATUS);
    const ids = [...new Set((employeeIds ?? []).map(Number))];
    if (!ids.length) throw bad('Select at least one employee');
    const results = { created: [], updated: [], skipped: [] };
    for (const id of ids) {
      const emp = db.prepare('SELECT * FROM employees WHERE id = ?').get(id);
      if (!emp) { results.skipped.push({ employeeId: id, reason: 'Employee not found' }); continue; }
      const name = fullName(emp);
      if (!ACTIVE_EMPLOYEE.includes(emp.status)) { results.skipped.push({ employeeId: id, title: emp.title ?? '', name, reason: `Status is ${emp.status}` }); continue; }
      if (date < emp.joining_date || (emp.relieving_date && date > emp.relieving_date)) { results.skipped.push({ employeeId: id, title: emp.title ?? '', name, reason: 'Outside employment dates' }); continue; }
      const existing = db.prepare('SELECT * FROM attendance WHERE employee_id = ? AND att_date = ?').get(emp.id, date);
      if (approvedLeaveOn(db, emp.id, date)) { results.skipped.push({ employeeId: id, title: emp.title ?? '', name, reason: 'On approved leave' }); continue; }
      const reason = nonWorkingReason(db, emp, date);
      if (reason) { results.skipped.push({ employeeId: id, title: emp.title ?? '', name, reason: reason === 'employee_off' ? 'Employee day off' : 'Weekly off' }); continue; }
      if (existing) { results.skipped.push({ employeeId: id, title: emp.title ?? '', name, reason: 'Already marked' }); continue; }
      checkDate(db, clock, emp, date);
      const newId = insertAttendance(db, clock, emp, { date, status, lateEntry, earlyExit, source: 'Tool' });
      results.created.push({ employeeId: id, title: emp.title ?? '', name, attendanceId: newId });
    }
    return results;
  });
}

/**
 * Plans a date-range mark without writing: every employee/date pair is either
 * planned or skipped with a reason. Date-level rules (future/backdating) throw
 * before anything is planned, so a failing date aborts the whole range.
 */
function attendanceRangePlan(db, clock, { from, to, employeeIds, status, lateEntry, earlyExit }) {
  if (!isDate(from) || !isDate(to) || from > to) throw bad('Enter a valid date range');
  if (daysBetween(from, to) > 366) throw bad('Date range is too large (at most 366 days)');
  if (!isManualCode(status)) throw bad(CHOOSE_STATUS);
  const ids = [...new Set((employeeIds ?? []).map(Number))];
  if (!ids.length) throw bad('Select at least one employee');
  const today = clock.today();
  const rawLimit = getSetting(db, 'attendance_backdated_days');
  for (const d of dateRange(from, to)) {
    if (d > today && getSetting(db, 'attendance_future_allowed') !== '1') throw bad('Attendance cannot be marked for a future date');
    if (rawLimit !== null && rawLimit !== '') {
      const limit = Number(rawLimit);
      if (Number.isFinite(limit) && limit >= 0 && d < addDays(today, -limit)) throw bad(`Attendance can be marked at most ${limit} days back`);
    }
  }
  const planned = [];
  const skipped = [];
  for (const d of dateRange(from, to)) {
    for (const id of ids) {
      const emp = db.prepare('SELECT * FROM employees WHERE id = ?').get(id);
      if (!emp) { skipped.push({ employeeId: id, date: d, reason: 'Employee not found' }); continue; }
      const name = fullName(emp);
      const skip = (reason) => skipped.push({ employeeId: id, title: emp.title ?? '', name, date: d, reason });
      if (!ACTIVE_EMPLOYEE.includes(emp.status)) { skip(`Status is ${emp.status}`); continue; }
      if (d < emp.joining_date || (emp.relieving_date && d > emp.relieving_date)) { skip('Outside employment dates'); continue; }
      const ts = trackingStart(db);
      if (ts && d < ts) { skip('Before tracking start'); continue; }
      if (approvedLeaveOn(db, emp.id, d)) { skip('On approved leave'); continue; }
      const offReason = nonWorkingReason(db, emp, d); if (offReason) { skip(offReason === 'employee_off' ? 'Employee day off' : 'Weekly off'); continue; }
      if (db.prepare('SELECT id FROM attendance WHERE employee_id = ? AND att_date = ?').get(emp.id, d)) { skip('Already marked'); continue; }
      planned.push({ emp, employeeId: id, title: emp.title ?? '', name, date: d, status, lateEntry: !!lateEntry, earlyExit: !!earlyExit });
    }
  }
  return { from, to, planned, skipped };
}

/** Preview of a date-range mark: what would be created and every skip, with reasons. */
export function previewAttendanceRange(db, clock, input) {
  const plan = attendanceRangePlan(db, clock, input);
  return {
    from: plan.from, to: plan.to,
    planned: plan.planned.map(({ emp, ...rest }) => rest),
    skipped: plan.skipped,
  };
}

/** Date-range marking in ONE transaction: a failing date saves nothing. */
export function markAttendanceRange(db, clock, input) {
  return transaction(db, () => {
    const plan = attendanceRangePlan(db, clock, input);
    const created = [];
    for (const p of plan.planned) {
      const id = insertAttendance(db, clock, p.emp, { date: p.date, status: p.status, lateEntry: p.lateEntry, earlyExit: p.earlyExit, source: 'Manual' });
      created.push({ employeeId: p.employeeId, title: p.title ?? '', name: p.name, date: p.date, attendanceId: id });
    }
    return { from: plan.from, to: plan.to, created, createdCount: created.length, skipped: plan.skipped };
  });
}

/**
 * Attendance Tool data: employees with no record, employees with a record, and
 * employees who cannot be marked on this date, each skipped one with its reason.
 */
export function attendanceTool(db, clock, f) {
  const date = f.date;
  if (!isDate(date)) throw bad('Choose a date');
  const where = [];
  const args = [];
  const status = f.status ?? 'Active';
  if (status !== 'all') { where.push('e.status = ?'); args.push(status); }
  for (const [key, col] of [['departmentId', 'department_id']]) {
    if (f[key]) { where.push(`e.${col} = ?`); args.push(Number(f[key])); }
  }
  if (f.q) { where.push('(e.search_key LIKE ? OR e.employee_number LIKE ?)'); args.push(`%${normalizeSearch(f.q)}%`, `%${f.q}%`); }
  const emps = db.prepare(
    `SELECT e.*, d.name_en AS department_en, d.name_ar AS department_ar FROM employees e
     LEFT JOIN departments d ON d.id = e.department_id
     ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY e.employee_number`,
  ).all(...args);
  const groups = { noAttendance: [], marked: [], skipped: [] };
  for (const e of emps) {
    const name = fullName(e);
    const base = { id: e.id, employee_number: e.employee_number, title: e.title ?? '', name, department: e.department_en ?? '' };
    if (!ACTIVE_EMPLOYEE.includes(e.status) && status === 'all') { groups.skipped.push({ ...base, reason: `Status is ${e.status}` }); continue; }
    if (date < e.joining_date || (e.relieving_date && date > e.relieving_date)) { groups.skipped.push({ ...base, reason: 'Outside employment dates' }); continue; }
    const att = db.prepare('SELECT * FROM attendance WHERE employee_id = ? AND att_date = ?').get(e.id, date);
    if (att) {
      groups.marked.push({ ...base, attendanceId: att.id, status: att.status, remaining: att.remaining_half_status, late: !!att.late_entry, early: !!att.early_exit });
      continue;
    }
    const leave = approvedLeaveOn(db, e.id, date);
    if (leave) { groups.skipped.push({ ...base, reason: `On approved leave (#${leave.id})` }); continue; }
    const reason = nonWorkingReason(db, e, date);
    if (reason) { groups.skipped.push({ ...base, reason: reason === 'employee_off' ? 'Employee day off' : 'Weekly off' }); continue; }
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
  if (f.codes) {
    const codes = String(f.codes).split(',').map((x) => x.trim()).filter((x) => CODES.includes(x));
    if (codes.length) { where.push(`a.status IN (${codes.map(() => '?').join(',')})`); args.push(...codes); }
  }
  if (f.late === '1' || f.late === 1) where.push("(a.status = 'L' OR a.late_entry = 1)");
  if (f.employeeId) { where.push('a.employee_id = ?'); args.push(Number(f.employeeId)); }
  if (f.departmentId) { where.push('e.department_id = ?'); args.push(Number(f.departmentId)); }
  if (f.source) { where.push('a.source = ?'); args.push(f.source); }
  return db.prepare(
    `SELECT a.*, e.employee_number, e.title, e.first_name, e.middle_name, e.last_name, e.family_name, e.full_name_ar,
            replace(replace(trim(e.first_name || ' ' || e.middle_name || ' ' || e.last_name || ' ' || e.family_name), '  ', ' '), '  ', ' ') AS employee_name,
            d.name_en AS department_en, d.name_ar AS department_ar,
            t.name_en AS leave_type_en, t.name_ar AS leave_type_ar, t.color AS leave_color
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
    const emp = getEmployee(db, cur.employee_id);
    checkDate(db, clock, emp, cur.att_date);
    const next = {
      status: raw.status ?? cur.status,
      remaining_half_status: raw.remainingStatus !== undefined ? raw.remainingStatus || null : (CODES.includes(cur.remaining_half_status) ? cur.remaining_half_status : null),
      in_time: raw.inTime !== undefined ? raw.inTime || null : cur.in_time,
      out_time: raw.outTime !== undefined ? raw.outTime || null : cur.out_time,
      working_hours: raw.workingHours !== undefined ? Number(raw.workingHours) || 0 : cur.working_hours,
      late_entry: raw.lateEntry !== undefined ? (raw.lateEntry ? 1 : 0) : cur.late_entry,
      early_exit: raw.earlyExit !== undefined ? (raw.earlyExit ? 1 : 0) : cur.early_exit,
      notes: raw.notes !== undefined ? String(raw.notes).slice(0, 300) : cur.notes,
    };
    if (!isManualCode(next.status)) throw bad(CHOOSE_STATUS);
    if (next.remaining_half_status && !CODES.includes(next.remaining_half_status)) throw bad('Invalid remaining-half status code');
    db.prepare(
      `UPDATE attendance SET ${EDITABLE.map((c) => `${c} = ?`).join(', ')}, updated_at = ? WHERE id = ?`,
    ).run(...EDITABLE.map((c) => next[c]), clock.now(), cur.id);
    const changed = EDITABLE.filter((c) => String(next[c] ?? '') !== String(cur[c] ?? ''));
    if (changed.length) audit(db, 'attendance', cur.id, 'update', { changed });
    return db.prepare('SELECT * FROM attendance WHERE id = ?').get(cur.id);
  });
}

export function deleteAttendance(db, id, clock = null) {
  return transaction(db, () => {
    const cur = db.prepare('SELECT * FROM attendance WHERE id = ?').get(Number(id));
    if (!cur) throw notFound('Attendance record not found');
    if (cur.leave_application_id) throw conflict('This record comes from a leave application. Cancel the leave to remove it.');
    if (clock) checkDate(db, clock, getEmployee(db, cur.employee_id), cur.att_date);
    db.prepare('DELETE FROM attendance WHERE id = ?').run(cur.id);
    audit(db, 'attendance', cur.id, 'delete', { status: cur.status, date: cur.att_date });
    return { ok: true };
  });
}

// ---------- daily tracking, missing-record alerts, present-day counts ----------

/**
 * Daily attendance tracking for one date: every active employee employed that
 * day with their recorded status, or why there is none (weekly off / missing).
 * Also month-to-date present-day counts and employees with no leave day
 * (LV/HP) recorded yet this year.
 */
export function dailyStatus(db, clock, date) {
  if (!isDate(date)) throw bad('Choose a date');
  const weeklyOff = weekendFor(db);
  const isOff = weeklyOff.includes(weekday(date));
  const placeholders = ACTIVE_EMPLOYEE.map(() => '?').join(',');
  const emps = db.prepare(
    `SELECT e.id, e.employee_number, e.title, e.first_name, e.middle_name, e.last_name, e.family_name, e.full_name_ar, e.status,
            d.name_en AS department_en, d.name_ar AS department_ar
     FROM employees e LEFT JOIN departments d ON d.id = e.department_id
     WHERE e.joining_date <= ? AND (e.relieving_date IS NULL OR e.relieving_date >= ?)
       AND e.status IN (${placeholders})
     ORDER BY e.employee_number`,
  ).all(date, date, ...ACTIVE_EMPLOYEE);
  const recs = new Map(
    db.prepare('SELECT employee_id, status, id, source, leave_application_id, late_entry, early_exit, notes FROM attendance WHERE att_date = ?').all(date).map((r) => [r.employee_id, r]),
  );
  const [mFrom] = monthRange(date.slice(0, 7));
  const presentPh = PRESENT_CODES.map(() => '?').join(',');
  const presentMtd = new Map(
    db.prepare(`SELECT employee_id, COUNT(*) AS n FROM attendance WHERE att_date BETWEEN ? AND ? AND status IN (${presentPh}) GROUP BY employee_id`)
      .all(mFrom, date, ...PRESENT_CODES)
      .map((r) => [r.employee_id, r.n]),
  );
  const yFrom = `${date.slice(0, 4)}-01-01`;
  const onLeave = new Set(
    db.prepare("SELECT DISTINCT employee_id FROM attendance WHERE att_date BETWEEN ? AND ? AND status IN ('LV', 'HP')")
      .all(yFrom, date)
      .map((r) => r.employee_id),
  );
  const trackStart = trackingStart(db);
  const rulesMap = rulesByEmployee(db, emps.map((e) => e.id));
  const rows = emps.map((e) => {
    const rec = recs.get(e.id) ?? null;
    const code = rec ? rec.status : null;
    const empOff = matchingRule(rulesMap.get(e.id) ?? [], date) !== null;
    return {
      employeeId: e.id,
      employeeNumber: e.employee_number,
      title: e.title ?? '',
      name: fullName(e),
      departmentEn: e.department_en ?? '',
      departmentAr: e.department_ar ?? '',
      status: e.status,
      code,
      dayOff: empOff,
      attendanceId: rec ? rec.id : null,
      lateEntry: rec ? rec.late_entry : 0,
      earlyExit: rec ? rec.early_exit : 0,
      note: rec ? rec.notes : '',
      source: rec ? rec.source : null,
      leaveApplicationId: rec ? rec.leave_application_id : null,
      state: code ? 'recorded' : (trackStart && date < trackStart) ? 'before' : (isOff || empOff) ? 'off' : 'missing',
      presentThisMonth: presentMtd.get(e.id) ?? 0,
      hasLeaveThisYear: onLeave.has(e.id),
    };
  });
  return {
    date,
    trackingStartsOn: trackStart,
    weeklyOff: isOff,
    rows,
    summary: {
      active: rows.length,
      recorded: rows.filter((r) => r.state === 'recorded').length,
      present: rows.filter((r) => r.code && PRESENT_CODES.includes(r.code)).length,
      off: rows.filter((r) => r.state === 'off').length,
      before: rows.filter((r) => r.state === 'before').length,
      missing: rows.filter((r) => r.state === 'missing').length,
    },
    noLeaveThisYear: rows.filter((r) => !r.hasLeaveThisYear).map((r) => ({ employeeId: r.employeeId, title: r.title ?? '', name: r.name })),
  };
}

/**
 * Sends a notification to every employee with no attendance record on the
 * date (working days only), de-duplicated per employee and date.
 */
export function sendMissingAlerts(db, clock, date) {
  if (!isDate(date)) throw bad('Choose a date');
  if (date > clock.today()) throw bad('Alerts can only be sent for today or earlier');
  const { rows } = dailyStatus(db, clock, date);
  const link = `missing-attendance:${date}`;
  const notified = [];
  const already = [];
  transaction(db, () => {
    for (const r of rows.filter((x) => x.state === 'missing')) {
      const seen = db.prepare('SELECT 1 AS one FROM notifications WHERE employee_id = ? AND link = ?').get(r.employeeId, link);
      if (seen) { already.push(r.employeeId); continue; }
      notify(db, {
        employeeId: r.employeeId,
        title: 'Missing attendance record',
        body: `No attendance was recorded for you on ${date}. If you were absent or on leave, please contact your manager.`,
        link,
      });
      notified.push(r.employeeId);
    }
  });
  return { date, notified, already, missing: notified.length + already.length };
}

/**
 * Present-days counter for one employee over a range: days present (P, L, TA,
 * TC), a per-code breakdown, and working days with no record. Defaults to the
 * current year up to today.
 */
export function presentDayCounts(db, clock, employeeId, f = {}) {
  const emp = getEmployee(db, employeeId);
  const to = isDate(f.to) ? f.to : clock.today();
  const from = isDate(f.from) ? f.from : `${to.slice(0, 4)}-01-01`;
  if (from > to) throw bad('The from date must be on or before the to date');
  const trackStart = trackingStart(db);
  const start = [emp.joining_date, from, trackStart].filter(Boolean).sort().at(-1);
  const end = emp.relieving_date && emp.relieving_date < to ? emp.relieving_date : to;
  const byCode = Object.fromEntries(CODES.map((c) => [c, 0]));
  let present = 0;
  let recorded = 0;
  let workingDays = 0;
  let missingDays = 0;
  if (start <= end) {
    const recs = new Map(
      db.prepare('SELECT att_date, status FROM attendance WHERE employee_id = ? AND att_date BETWEEN ? AND ?')
        .all(emp.id, start, end)
        .map((r) => [r.att_date, r.status]),
    );
    const weeklyOff = weekendFor(db);
    const empRules = listRules(db, emp.id);
    for (const d of dateRange(start, end)) {
      const off = weeklyOff.includes(weekday(d)) || matchingRule(empRules, d) !== null;
      if (!off) workingDays++;
      const code = recs.get(d);
      if (code) {
        recorded++;
        if (code in byCode) byCode[code]++;
        if (PRESENT_CODES.includes(code)) present++;
      } else if (!off) {
        missingDays++;
      }
    }
  }
  return { employeeId: emp.id, from: start, to: end, present, workingDays, recorded, missingDays, byCode };
}

export { statusLabel };
