import { transaction, audit, getSetting, queueEmail, notify } from './common.js';
import { isDate, addDays, dateRange, daysBetween, weekday } from '../core/dates.js';
import { bad, conflict, notFound } from '../core/errors.js';
import { PRESENT_CODES, statusLabel } from '../core/statuses.js';

export const ACTIVE_EMPLOYEE = ['Active', 'On Notice'];
const floorHalf = (n) => Math.floor(n * 2) / 2;
const LEAVE_STATUS_TEXT = {
  Open: { en: 'submitted', ar: 'تم تقديمها' },
  Approved: { en: 'approved', ar: 'تمت الموافقة عليها' },
  Rejected: { en: 'rejected', ar: 'تم رفضها' },
  Cancelled: { en: 'cancelled', ar: 'تم إلغاؤها' },
};

// ---------- lookups ----------
export function getEmployee(db, id) {
  const e = db.prepare('SELECT * FROM employees WHERE id = ?').get(Number(id));
  if (!e) throw notFound('Employee not found');
  return e;
}
export function getLeaveType(db, id) {
  const t = db.prepare('SELECT * FROM leave_types WHERE id = ?').get(Number(id));
  if (!t) throw notFound('Leave type not found');
  return t;
}
export function getApplication(db, id) {
  const a = db.prepare('SELECT * FROM leave_applications WHERE id = ?').get(Number(id));
  if (!a) throw notFound('Leave application not found');
  return a;
}
export function getPolicy(db, id) {
  const p = db.prepare('SELECT * FROM leave_policies WHERE id = ?').get(Number(id));
  if (!p) throw notFound('Leave policy not found');
  return p;
}

// ---------- day math ----------
/** Weekly off days for an employee: their holiday list's days (even an explicit empty set), or the company default when they have no list. */
export function weekendFor(db, emp) {
  if (emp.holiday_list_id) {
    const hl = db.prepare('SELECT weekly_off FROM holiday_lists WHERE id = ?').get(emp.holiday_list_id);
    if (hl) return JSON.parse(hl.weekly_off || '[]');
  }
  return JSON.parse(getSetting(db, 'weekly_off') ?? '[0,6]');
}

/**
 * Marital-status eligibility of a leave type for an employee.
 * Returns an error message, or null when the employee may use the type.
 */
export function maritalEligibilityError(emp, type) {
  const elig = type?.marital_eligibility ?? 'Any';
  if (!elig || elig === 'Any') return null;
  if (!emp?.marital_status) {
    return `This leave type is only available to ${elig.toLowerCase()} employees — please set ${emp.first_name}'s marital status to ${elig} first`;
  }
  if (emp.marital_status !== elig) return `This leave type is only available to ${elig.toLowerCase()} employees`;
  return null;
}

/** Mandatory holidays (optional holidays do not remove days) from the employee's list. */
export function holidayDates(db, emp, from, to) {
  const set = new Set();
  if (!emp.holiday_list_id) return set;
  const rows = db
    .prepare('SELECT holiday_date FROM holidays WHERE holiday_list_id = ? AND holiday_date BETWEEN ? AND ? AND is_optional = 0')
    .all(emp.holiday_list_id, from, to);
  for (const r of rows) set.add(r.holiday_date);
  return set;
}

/** Non-working status of a single day for an employee. */
export function nonWorkingReason(db, emp, date) {
  if (holidayDates(db, emp, date, date).has(date)) return 'holiday';
  if (weekendFor(db, emp).includes(weekday(date))) return 'weekly_off';
  return null;
}

/**
 * Counts leave days. Weekly offs and holidays are skipped unless the leave type includes them.
 * A half-day date counts 0.5.
 */
export function calcLeaveDays({ from, to, halfDay, halfDate, leaveType, weekendDays, holidays }) {
  const breakdown = [];
  let days = 0;
  for (const d of dateRange(from, to)) {
    const weekly = weekendDays.includes(weekday(d));
    const holiday = holidays.has(d);
    if ((weekly || holiday) && !leaveType.include_holidays) {
      breakdown.push({ date: d, value: 0, reason: holiday ? 'holiday' : 'weekly_off' });
      continue;
    }
    const isHalf = halfDay && d === halfDate;
    const value = isHalf ? 0.5 : 1;
    days += value;
    const reason = isHalf ? 'half_day' : holiday ? 'counted_holiday' : weekly ? 'counted_weekly_off' : 'working';
    breakdown.push({ date: d, value, reason });
  }
  return { days, breakdown };
}

// ---------- ledger balances ----------
/** Balance = sum of all ledger entries. */
export function ledgerBalance(db, employeeId, leaveTypeId) {
  return db
    .prepare('SELECT COALESCE(SUM(leaves), 0) AS v FROM leave_ledger WHERE employee_id = ? AND leave_type_id = ?')
    .get(employeeId, leaveTypeId).v;
}

export function pendingDays(db, employeeId, leaveTypeId, excludeId = 0) {
  return db
    .prepare(`SELECT COALESCE(SUM(total_days), 0) AS v FROM leave_applications
              WHERE employee_id = ? AND leave_type_id = ? AND status = 'Open' AND id <> ?`)
    .get(employeeId, leaveTypeId, excludeId).v;
}

export function leaveSummary(db, employeeId) {
  const emp = getEmployee(db, employeeId);
  const types = db.prepare('SELECT * FROM leave_types WHERE is_active = 1 ORDER BY name_en').all();
  return types.map((t) => {
    const s = db
      .prepare(
        `SELECT
           COALESCE(SUM(CASE WHEN transaction_type IN ('allocation','carry_forward','allocation_reversal') THEN leaves END), 0) AS total,
           COALESCE(-SUM(CASE WHEN transaction_type IN ('application','application_reversal') THEN leaves END), 0) AS used,
           COALESCE(-SUM(CASE WHEN transaction_type = 'expiry' THEN leaves END), 0) AS expired,
           COALESCE(SUM(CASE WHEN transaction_type IN ('adjustment','encashment') THEN leaves END), 0) AS other,
           COALESCE(SUM(leaves), 0) AS balance
         FROM leave_ledger WHERE employee_id = ? AND leave_type_id = ?`,
      )
      .get(emp.id, t.id);
    const pending = pendingDays(db, emp.id, t.id);
    const maritalError = maritalEligibilityError(emp, t);
    return {
      leaveTypeId: t.id,
      nameEn: t.name_en,
      nameAr: t.name_ar,
      color: t.color,
      maritalEligibility: t.marital_eligibility ?? 'Any',
      eligible: !maritalError,
      maritalError,
      isLwp: !!t.is_lwp,
      total: s.total,
      used: s.used,
      expired: s.expired,
      other: s.other,
      pending,
      balance: s.balance,
      available: s.balance - pending,
      selectable: !maritalError && (s.balance > 0 || !!t.is_lwp),
    };
  });
}

// ---------- approver ----------
export function resolveApprover(db, emp) {
  if (emp.leave_approver_id) return emp.leave_approver_id;
  if (emp.reports_to_id) return emp.reports_to_id;
  if (emp.department_id) {
    const head = db.prepare('SELECT head_employee_id FROM departments WHERE id = ?').get(emp.department_id);
    if (head?.head_employee_id) return head.head_employee_id;
  }
  return null;
}

// ---------- validation ----------
/**
 * Collects every rule violation for an application without writing.
 * mode 'submit' runs the submit-only rules (backdating, service length). mode 'approve' re-checks the rules that can change in between.
 */
export function validateApplication(db, clock, input, mode = 'submit') {
  const errors = [];
  const warnings = [];
  const emp = db.prepare('SELECT * FROM employees WHERE id = ?').get(Number(input.employeeId));
  if (!emp) return { errors: ['Choose an employee'], warnings };
  const type = db.prepare('SELECT * FROM leave_types WHERE id = ?').get(Number(input.leaveTypeId));
  if (!type) return { errors: ['Choose a leave type'], warnings, emp };

  const from = input.fromDate;
  const to = input.toDate;
  const isHalf = !!input.halfDay;
  const halfDate = isHalf ? input.halfDayDate : null;
  if (!isDate(from) || !isDate(to)) errors.push('Enter valid from and to dates');
  else if (from > to) errors.push('The to date must be on or after the from date');
  if (!ACTIVE_EMPLOYEE.includes(emp.status)) errors.push(`${emp.first_name} is ${emp.status}, so leave cannot be applied`);
  if (!type.is_active) errors.push('This leave type is inactive');
  if (errors.length) return { errors, warnings, emp, type };

  const maritalError = maritalEligibilityError(emp, type);
  if (maritalError) errors.push(maritalError);
  if (from < emp.joining_date) errors.push('Leave cannot start before the joining date');
  if (emp.relieving_date && to > emp.relieving_date) errors.push('Leave cannot run past the relieving date');
  if (mode === 'submit') {
    if (type.applicable_after_days > 0 && daysBetween(emp.joining_date, from) < type.applicable_after_days) {
      errors.push(`${type.name_en} is available after ${type.applicable_after_days} days of service`);
    }
    const limit = getSetting(db, 'leave_backdated_days');
    if (limit !== null && limit !== '' && from < addDays(clock.today(), -Number(limit))) {
      errors.push(`Backdated leave is limited to ${limit} days`);
    }
  }
  if (isHalf) {
    if (!type.allow_half_day) errors.push(`${type.name_en} does not allow half days`);
    if (!isDate(halfDate) || halfDate < from || halfDate > to) errors.push('The half-day date must fall inside the leave range');
  }

  const weekendDays = weekendFor(db, emp);
  const holidays = holidayDates(db, emp, from, to);
  const validHalf = isHalf && isDate(halfDate) && halfDate >= from && halfDate <= to;
  const calc = calcLeaveDays({ from, to, halfDay: validHalf, halfDate, leaveType: type, weekendDays, holidays });
  if (calc.days <= 0) errors.push('No working days in this range (weekly offs and holidays are excluded)');
  if (validHalf) {
    const hb = calc.breakdown.find((b) => b.date === halfDate);
    if (hb && hb.value === 0) errors.push('The half-day date is a weekly off or holiday');
  }
  if (type.max_continuous_days > 0 && calc.days > type.max_continuous_days) {
    errors.push(`${type.name_en} allows at most ${type.max_continuous_days} continuous days`);
  }

  const overlap = db
    .prepare(
      `SELECT id, from_date, to_date FROM leave_applications
       WHERE employee_id = ? AND status IN ('Open','Approved') AND from_date <= ? AND to_date >= ? AND id <> ? LIMIT 1`,
    )
    .get(emp.id, to, from, Number(input.id ?? 0));
  if (overlap) errors.push(`Overlaps leave application #${overlap.id} (${overlap.from_date} to ${overlap.to_date})`);

  const block = db
    .prepare(
      `SELECT reason, from_date, to_date FROM leave_block_list
       WHERE from_date <= ? AND to_date >= ? AND (department_id IS NULL OR department_id = ?) LIMIT 1`,
    )
    .get(to, from, emp.department_id ?? -1);
  if (block) errors.push(`Leave is blocked for these dates${block.reason ? ' (' + block.reason + ')' : ''}: ${block.from_date} to ${block.to_date}`);

  const att = db
    .prepare(
      `SELECT att_date, status FROM attendance
       WHERE employee_id = ? AND att_date BETWEEN ? AND ? AND status IN (${PRESENT_CODES.map(() => '?').join(',')})
       ORDER BY att_date LIMIT 1`,
    )
    .get(emp.id, from, to, ...PRESENT_CODES);
  if (att) errors.push(`Attendance is already marked ${statusLabel(att.status)} (${att.status}) on ${att.att_date}, so leave cannot cover that day`);

  const approverId = input.approverId != null && input.approverId !== '' ? Number(input.approverId) : resolveApprover(db, emp);
  if (!approverId) {
    if (getSetting(db, 'leave_approver_required') === '1') errors.push('No approver: set a leave approver, a manager, or a department head');
  } else if (approverId === emp.id && getSetting(db, 'leave_prohibit_self_approval') === '1') {
    errors.push('Self-approval is not allowed');
  }

  const balanceBefore = ledgerBalance(db, emp.id, type.id);
  const pending = pendingDays(db, emp.id, type.id, Number(input.id ?? 0));
  if (mode === 'submit' && !type.is_lwp && !type.allow_negative && balanceBefore - pending < calc.days) {
    warnings.push(`Only ${balanceBefore - pending} day(s) available; this application needs ${calc.days}. Approval will be refused.`);
  }
  return {
    errors,
    warnings,
    emp,
    type,
    calc,
    approverId,
    balanceBefore,
    pending,
    balanceAfter: balanceBefore - (calc.days || 0),
  };
}

// ---------- attendance side effects ----------
function applyLeaveToAttendance(db, app, calc, emp, now) {
  for (const day of calc.breakdown) {
    if (day.value === 0) continue;
    const isHalf = day.reason === 'half_day';
    const status = isHalf ? 'HP' : 'LV';
    const remaining = null;
    const existing = db.prepare('SELECT * FROM attendance WHERE employee_id = ? AND att_date = ?').get(emp.id, day.date);
    if (existing) {
      if (PRESENT_CODES.includes(existing.status)) {
        throw conflict(`Attendance is already marked ${statusLabel(existing.status)} (${existing.status}) on ${day.date}`);
      }
      db.prepare(
        `UPDATE attendance SET status = ?, remaining_half_status = ?, leave_type_id = ?, leave_application_id = ?,
           prev_status = ?, prev_remaining_status = ?, prev_source = ?, source = 'Leave', updated_at = ?
         WHERE id = ?`,
      ).run(status, remaining, app.leave_type_id, app.id, existing.status, existing.remaining_half_status, existing.source, now, existing.id);
    } else {
      db.prepare(
        `INSERT INTO attendance (employee_id, att_date, status, remaining_half_status, leave_type_id, leave_application_id,
           source, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 'Leave', ?, ?)`,
      ).run(emp.id, day.date, status, remaining, app.leave_type_id, app.id, now, now);
    }
  }
}

function reverseLeaveAttendance(db, appId, now) {
  const rows = db.prepare('SELECT * FROM attendance WHERE leave_application_id = ?').all(appId);
  for (const r of rows) {
    if (r.prev_status) {
      db.prepare(
        `UPDATE attendance SET status = ?, remaining_half_status = ?, leave_type_id = NULL, leave_application_id = NULL,
           prev_status = NULL, prev_remaining_status = NULL, prev_source = NULL, source = ?, updated_at = ?
         WHERE id = ?`,
      ).run(r.prev_status, r.prev_remaining_status, r.prev_source ?? 'Manual', now, r.id);
    } else {
      db.prepare('DELETE FROM attendance WHERE id = ?').run(r.id);
    }
  }
  return rows.length;
}

function notifyEmployee(db, app, status, extra = '') {
  const t = LEAVE_STATUS_TEXT[status];
  const type = db.prepare('SELECT name_en, name_ar FROM leave_types WHERE id = ?').get(app.leave_type_id);
  const range = `${app.from_date} → ${app.to_date}${app.half_day ? ` (half day ${app.half_day_date})` : ''}`;
  const subject = `Leave application #${app.id} ${t.en}`;
  const body = [
    `Your ${type.name_en} application (${range}, ${app.total_days} day(s)) is ${t.en}.${extra}`,
    `طلب الإجازة ${type.name_ar || type.name_en} (${range}، ${app.total_days} يوم) ${t.ar}.`,
  ].join('\n');
  queueEmail(db, { employeeId: app.employee_id, subject, body, template: `leave_${status.toLowerCase()}` });
  notify(db, { employeeId: app.employee_id, title: subject, body, link: `#/leave/applications?id=${app.id}` });
}

// ---------- applications ----------
export function submitLeave(db, clock, input) {
  return transaction(db, () => {
    const v = validateApplication(db, clock, input, 'submit');
    if (v.errors.length) throw bad(v.errors[0], v.errors);
    const now = new Date().toISOString();
    const halfDate = input.halfDay ? input.halfDayDate : null;
    const r = db
      .prepare(
        `INSERT INTO leave_applications (employee_id, leave_type_id, from_date, to_date, half_day, half_day_date, total_days,
           reason, approver_id, status, posting_date, created_at, updated_at)
         VALUES (?,?,?,?,?,?,?,?,?,'Open',?,?,?)`,
      )
      .run(v.emp.id, v.type.id, input.fromDate, input.toDate, input.halfDay ? 1 : 0, halfDate, v.calc.days,
        String(input.reason ?? '').slice(0, 500), v.approverId, clock.today(), now, now);
    const id = Number(r.lastInsertRowid);
    audit(db, 'leave_application', id, 'submit', { employee: v.emp.id, days: v.calc.days });
    const app = getApplication(db, id);
    notifyEmployee(db, app, 'Open');
    return { application: app, calc: v.calc, warnings: v.warnings };
  });
}

function assertDecidable(db, app, approverId) {
  if (app.status !== 'Open') throw conflict(`Only open applications can be decided (this one is ${app.status})`);
  if (!approverId) throw bad('Choose who is making the decision');
  const approver = getEmployee(db, approverId);
  if (!ACTIVE_EMPLOYEE.includes(approver.status)) throw bad(`${approver.first_name} is ${approver.status} and cannot approve`);
  if (approver.id === app.employee_id && getSetting(db, 'leave_prohibit_self_approval') === '1') {
    throw bad('Self-approval is not allowed. Another person must decide this application.');
  }
}

export function approveLeave(db, clock, id, { approverId, note = '' }) {
  return transaction(db, () => {
    const app = getApplication(db, id);
    assertDecidable(db, app, Number(approverId));
    const emp = getEmployee(db, app.employee_id);
    const type = getLeaveType(db, app.leave_type_id);
    const v = validateApplication(db, clock, { ...app, employeeId: app.employee_id, leaveTypeId: app.leave_type_id, halfDay: !!app.half_day, halfDayDate: app.half_day_date, fromDate: app.from_date, toDate: app.to_date, id: app.id, approverId }, 'approve');
    if (v.errors.length) throw conflict(v.errors[0], v.errors);
    const balance = ledgerBalance(db, emp.id, type.id);
    if (!type.is_lwp && !type.allow_negative && balance < app.total_days) {
      throw conflict(`Insufficient balance: ${balance} day(s) available, ${app.total_days} requested`, { balance, requested: app.total_days });
    }
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO leave_ledger (employee_id, leave_type_id, from_date, to_date, leaves, transaction_type, source_type, source_id, remarks, created_at)
       VALUES (?, ?, ?, ?, ?, 'application', 'leave_application', ?, ?, ?)`,
    ).run(emp.id, type.id, app.from_date, app.to_date, -app.total_days, app.id, `Leave #${app.id}`, now);
    applyLeaveToAttendance(db, app, v.calc, emp, now);
    db.prepare(
      `UPDATE leave_applications SET status = 'Approved', decided_by = ?, decided_at = ?, decision_note = ?, approver_id = ?, updated_at = ? WHERE id = ?`,
    ).run(approverId, now, String(note).slice(0, 500), approverId, now, app.id);
    audit(db, 'leave_application', app.id, 'approve', { by: approverId, days: app.total_days });
    const updated = getApplication(db, app.id);
    notifyEmployee(db, updated, 'Approved');
    return updated;
  });
}

export function rejectLeave(db, clock, id, { approverId, note = '' }) {
  return transaction(db, () => {
    const app = getApplication(db, id);
    assertDecidable(db, app, Number(approverId));
    if (!String(note).trim()) throw bad('Give a reason for rejecting');
    const now = new Date().toISOString();
    db.prepare(`UPDATE leave_applications SET status = 'Rejected', decided_by = ?, decided_at = ?, decision_note = ?, updated_at = ? WHERE id = ?`)
      .run(approverId, now, String(note).slice(0, 500), now, app.id);
    audit(db, 'leave_application', app.id, 'reject', { by: approverId });
    const updated = getApplication(db, app.id);
    notifyEmployee(db, updated, 'Rejected', ` Reason: ${note}`);
    return updated;
  });
}

/** Cancelling an approved application restores the balance and removes or reverts the linked attendance. */
export function cancelLeave(db, clock, id, { note = '' } = {}) {
  return transaction(db, () => {
    const app = getApplication(db, id);
    if (app.status === 'Cancelled') throw conflict('This application is already cancelled');
    if (app.status === 'Rejected') throw conflict('Rejected applications cannot be cancelled');
    const now = new Date().toISOString();
    let attendanceChanged = 0;
    if (app.status === 'Approved') {
      db.prepare(
        `INSERT INTO leave_ledger (employee_id, leave_type_id, from_date, to_date, leaves, transaction_type, source_type, source_id, remarks, created_at)
         VALUES (?, ?, ?, ?, ?, 'application_reversal', 'leave_application', ?, ?, ?)`,
      ).run(app.employee_id, app.leave_type_id, app.from_date, app.to_date, app.total_days, app.id, `Cancel leave #${app.id}`, now);
      attendanceChanged = reverseLeaveAttendance(db, app.id, now);
    }
    db.prepare(`UPDATE leave_applications SET status = 'Cancelled', decision_note = ?, updated_at = ? WHERE id = ?`)
      .run(String(note).slice(0, 500), now, app.id);
    audit(db, 'leave_application', app.id, 'cancel', { previous: app.status, attendanceChanged });
    const updated = getApplication(db, app.id);
    notifyEmployee(db, updated, 'Cancelled');
    return { application: updated, attendanceChanged };
  });
}

export function listApplications(db, f = {}) {
  const where = [];
  const args = [];
  if (f.status && f.status !== 'all') { where.push('a.status = ?'); args.push(f.status); }
  if (f.employeeId) { where.push('a.employee_id = ?'); args.push(Number(f.employeeId)); }
  if (f.leaveTypeId) { where.push('a.leave_type_id = ?'); args.push(Number(f.leaveTypeId)); }
  if (f.from) { where.push('a.to_date >= ?'); args.push(f.from); }
  if (f.to) { where.push('a.from_date <= ?'); args.push(f.to); }
  if (f.departmentId) { where.push('e.department_id = ?'); args.push(Number(f.departmentId)); }
  return db.prepare(
    `SELECT a.*, e.employee_number, e.first_name || ' ' || e.last_name AS employee_name, e.department_id,
            t.name_en AS type_en, t.name_ar AS type_ar, t.color, ap.first_name || ' ' || ap.last_name AS approver_name
     FROM leave_applications a
     JOIN employees e ON e.id = a.employee_id
     JOIN leave_types t ON t.id = a.leave_type_id
     LEFT JOIN employees ap ON ap.id = a.approver_id
     ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
     ORDER BY a.from_date DESC, a.id DESC LIMIT 1000`,
  ).all(...args);
}

// ---------- leave types ----------
const TYPE_FIELDS = {
  maxLeavesPerPeriod: 'max_leaves_per_period', applicableAfterDays: 'applicable_after_days', maxContinuousDays: 'max_continuous_days',
  isLwp: 'is_lwp', isOptional: 'is_optional', isCompensatory: 'is_compensatory', includeHolidays: 'include_holidays',
  allowNegative: 'allow_negative', allowHalfDay: 'allow_half_day', carryForward: 'carry_forward', carryForwardMax: 'carry_forward_max',
  carryForwardExpiryDays: 'carry_forward_expiry_days', earnedLeave: 'earned_leave', earnedFrequency: 'earned_frequency',
  encashable: 'encashable', color: 'color', icon: 'icon', isActive: 'is_active', maritalEligibility: 'marital_eligibility',
};

function typeValues(raw, base = {}) {
  const v = { ...base };
  if (raw.nameEn !== undefined) v.name_en = String(raw.nameEn).trim().slice(0, 120);
  if (raw.nameAr !== undefined) v.name_ar = String(raw.nameAr).trim().slice(0, 120);
  for (const [k, col] of Object.entries(TYPE_FIELDS)) {
    if (raw[k] === undefined) continue;
    if (['isLwp', 'isOptional', 'isCompensatory', 'includeHolidays', 'allowNegative', 'allowHalfDay', 'carryForward', 'earnedLeave', 'encashable', 'isActive'].includes(k)) v[col] = raw[k] ? 1 : 0;
    else if (k === 'maritalEligibility') {
      const elig = String(raw[k] ?? 'Any').trim();
      if (!['Any', 'Single', 'Married'].includes(elig)) throw bad('Marital eligibility must be Any, Single or Married');
      v[col] = elig;
    }
    else if (['color', 'icon', 'earnedFrequency'].includes(k)) v[col] = String(raw[k]).slice(0, 40);
    else {
      const n = Number(raw[k]);
      if (!Number.isFinite(n) || n < 0) throw bad(`${k} must be a number of 0 or more`);
      v[col] = n;
    }
  }
  if (!v.name_en) throw bad('English name is required');
  if (v.max_leaves_per_period > 0 && v.max_continuous_days > v.max_leaves_per_period) {
    throw bad('Max continuous days cannot exceed the max leaves per period');
  }
  return v;
}

export const leaveTypeService = {
  list(db) {
    return db.prepare('SELECT * FROM leave_types ORDER BY name_en').all();
  },
  create(db, raw) {
    return transaction(db, () => {
      const v = typeValues(raw, { name_ar: '' });
      if (db.prepare('SELECT 1 FROM leave_types WHERE name_en = ?').get(v.name_en)) throw conflict(`Leave type "${v.name_en}" already exists`);
      const cols = Object.keys(v);
      const r = db.prepare(`INSERT INTO leave_types (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`).run(...cols.map((c) => v[c]));
      return getLeaveType(db, r.lastInsertRowid);
    });
  },
  update(db, id, raw) {
    return transaction(db, () => {
      const cur = getLeaveType(db, id);
      const v = typeValues(raw, cur);
      const cols = Object.keys(v).filter((c) => c !== 'id');
      db.prepare(`UPDATE leave_types SET ${cols.map((c) => `${c} = ?`).join(', ')} WHERE id = ?`).run(...cols.map((c) => v[c]), cur.id);
      return getLeaveType(db, cur.id);
    });
  },
  remove(db, id) {
    return transaction(db, () => {
      const t = getLeaveType(db, id);
      for (const [table, label] of [['leave_applications', 'applications'], ['leave_ledger', 'ledger entries'], ['leave_policy_rows', 'policy rows']]) {
        if (db.prepare(`SELECT 1 FROM ${table} WHERE leave_type_id = ? LIMIT 1`).get(t.id)) {
          throw conflict(`${t.name_en} is used by ${label}. Deactivate it instead of deleting.`);
        }
      }
      db.prepare('DELETE FROM leave_types WHERE id = ?').run(t.id);
      return { ok: true };
    });
  },
};

// ---------- policies ----------
function policyRowsInput(db, rows) {
  if (!Array.isArray(rows) || rows.length === 0) throw bad('Add at least one leave type row');
  const seen = new Set();
  return rows.map((r) => {
    const type = getLeaveType(db, r.leaveTypeId);
    if (seen.has(type.id)) throw bad(`${type.name_en} appears twice in this policy`);
    seen.add(type.id);
    const annual = Number(r.annual);
    if (!Number.isFinite(annual) || annual < 0) throw bad(`Annual allocation for ${type.name_en} must be 0 or more`);
    if (type.max_leaves_per_period > 0 && annual > type.max_leaves_per_period) {
      throw bad(`${type.name_en} allows at most ${type.max_leaves_per_period} days; ${annual} exceeds the leave type maximum`);
    }
    let annualMarried = null;
    if (r.annualMarried !== undefined && r.annualMarried !== null && r.annualMarried !== '') {
      annualMarried = Number(r.annualMarried);
      if (!Number.isFinite(annualMarried) || annualMarried < 0) throw bad(`Married allocation for ${type.name_en} must be 0 or more`);
      if (type.max_leaves_per_period > 0 && annualMarried > type.max_leaves_per_period) {
        throw bad(`Married allocation for ${type.name_en} (${annualMarried}) exceeds it — the leave type maximum is ${type.max_leaves_per_period}`);
      }
    }
    return { leaveTypeId: type.id, annual, annualMarried };
  });
}

export const policyService = {
  list(db) {
    return db.prepare(
      `SELECT p.*, (SELECT COUNT(*) FROM leave_policy_rows r WHERE r.policy_id = p.id) AS row_count
       FROM leave_policies p ORDER BY p.name`,
    ).all();
  },
  get(db, id) {
    const p = getPolicy(db, id);
    const rows = db.prepare(
      `SELECT r.leave_type_id, r.annual_allocation, r.annual_allocation_married, t.name_en, t.name_ar, t.max_leaves_per_period, t.marital_eligibility
       FROM leave_policy_rows r JOIN leave_types t ON t.id = r.leave_type_id WHERE r.policy_id = ? ORDER BY t.name_en`,
    ).all(p.id);
    return { ...p, rows };
  },
  create(db, clock, raw) {
    return transaction(db, () => {
      const name = String(raw.name ?? '').trim();
      if (!name) throw bad('Policy name is required');
      if (db.prepare('SELECT 1 FROM leave_policies WHERE name = ?').get(name)) throw conflict(`A policy named "${name}" already exists`);
      const rows = policyRowsInput(db, raw.rows);
      const now = clock.now();
      const r = db.prepare("INSERT INTO leave_policies (name, status, created_at, updated_at) VALUES (?, 'Draft', ?, ?)").run(name, now, now);
      const id = Number(r.lastInsertRowid);
      for (const row of rows) db.prepare('INSERT INTO leave_policy_rows (policy_id, leave_type_id, annual_allocation, annual_allocation_married) VALUES (?,?,?,?)').run(id, row.leaveTypeId, row.annual, row.annualMarried);
      return this.get(db, id);
    });
  },
  update(db, clock, id, raw) {
    return transaction(db, () => {
      const p = getPolicy(db, id);
      const name = raw.name !== undefined ? String(raw.name).trim() : p.name;
      if (!name) throw bad('Policy name is required');
      if (name !== p.name && db.prepare('SELECT 1 FROM leave_policies WHERE name = ? AND id <> ?').get(name, p.id)) throw conflict(`A policy named "${name}" already exists`);
      if (p.status === 'Submitted') {
        if (raw.rows !== undefined) throw conflict('Policy rows are locked after submission. Only the name can change.');
      } else if (raw.rows !== undefined) {
        const rows = policyRowsInput(db, raw.rows);
        db.prepare('DELETE FROM leave_policy_rows WHERE policy_id = ?').run(p.id);
        for (const row of rows) db.prepare('INSERT INTO leave_policy_rows (policy_id, leave_type_id, annual_allocation, annual_allocation_married) VALUES (?,?,?,?)').run(p.id, row.leaveTypeId, row.annual, row.annualMarried);
      }
      db.prepare('UPDATE leave_policies SET name = ?, updated_at = ? WHERE id = ?').run(name, clock.now(), p.id);
      audit(db, 'leave_policy', p.id, 'update', { locked: p.status === 'Submitted' });
      return this.get(db, p.id);
    });
  },
  submit(db, clock, id) {
    return transaction(db, () => {
      const p = getPolicy(db, id);
      if (p.status === 'Submitted') throw conflict('Policy is already submitted');
      const n = db.prepare('SELECT COUNT(*) n FROM leave_policy_rows WHERE policy_id = ?').get(p.id).n;
      if (n === 0) throw bad('Add at least one row before submitting');
      db.prepare("UPDATE leave_policies SET status = 'Submitted', updated_at = ? WHERE id = ?").run(clock.now(), p.id);
      return this.get(db, p.id);
    });
  },
  remove(db, id) {
    return transaction(db, () => {
      const p = getPolicy(db, id);
      if (p.status === 'Submitted') throw conflict('A submitted policy cannot be deleted. Its rows are locked; cancel its assignments instead.');
      if (db.prepare('SELECT 1 FROM leave_policy_assignments WHERE policy_id = ? LIMIT 1').get(p.id)) throw conflict('This policy has assignments and cannot be deleted.');
      db.prepare('DELETE FROM leave_policy_rows WHERE policy_id = ?').run(p.id);
      db.prepare('DELETE FROM leave_policies WHERE id = ?').run(p.id);
      audit(db, 'leave_policy', p.id, 'delete', { name: p.name });
      return { ok: true };
    });
  },
};

// ---------- allocation ----------
/**
 * Per-row amounts for a policy over a period. Pro-rated from the joining date when the
 * employee joins mid-period. Married employees get the married amount where a row has
 * one. Leave types the employee is not eligible for (marital status) are not allocated:
 * they are listed in `skipped` instead of `rows`.
 */
export function policyPlan(db, emp, policy, fromDate, toDate) {
  const start = emp.joining_date > fromDate ? emp.joining_date : fromDate;
  const prorated = start !== fromDate;
  const frac = (daysBetween(start, toDate) + 1) / (daysBetween(fromDate, toDate) + 1);
  const rows = db.prepare(
    `SELECT r.leave_type_id, r.annual_allocation, r.annual_allocation_married, t.marital_eligibility, t.name_en
     FROM leave_policy_rows r JOIN leave_types t ON t.id = r.leave_type_id WHERE r.policy_id = ?`,
  ).all(policy.id);
  const out = [];
  const skipped = [];
  for (const r of rows) {
    if (r.marital_eligibility && r.marital_eligibility !== 'Any' && emp.marital_status !== r.marital_eligibility) {
      skipped.push({ leaveTypeId: r.leave_type_id, nameEn: r.name_en, maritalEligibility: r.marital_eligibility, reason: `Only available to ${r.marital_eligibility.toLowerCase()} employees` });
      continue;
    }
    const base = emp.marital_status === 'Married' && r.annual_allocation_married != null ? r.annual_allocation_married : r.annual_allocation;
    out.push({ leaveTypeId: r.leave_type_id, amount: prorated ? floorHalf(base * frac) : base });
  }
  return {
    start,
    prorated,
    fraction: prorated ? Math.round(frac * 1000) / 1000 : 1,
    rows: out,
    skipped,
  };
}

function insertAllocation(db, clock, { employeeId, leaveTypeId, fromDate, toDate, leaves, policyAssignmentId = null }) {
  const type = getLeaveType(db, leaveTypeId);
  const emp = getEmployee(db, employeeId);
  const maritalError = maritalEligibilityError(emp, type);
  if (maritalError) throw bad(maritalError);
  if (type.max_leaves_per_period > 0 && leaves > type.max_leaves_per_period) {
    throw bad(`${type.name_en} allows at most ${type.max_leaves_per_period} days per period`);
  }
  const now = clock.now();
  const r = db.prepare(
    `INSERT INTO leave_allocations (employee_id, leave_type_id, from_date, to_date, new_leaves, policy_assignment_id, status, created_at)
     VALUES (?,?,?,?,?,?,'Submitted',?)`,
  ).run(employeeId, leaveTypeId, fromDate, toDate, leaves, policyAssignmentId, now);
  const id = Number(r.lastInsertRowid);
  db.prepare(
    `INSERT INTO leave_ledger (employee_id, leave_type_id, from_date, to_date, leaves, transaction_type, source_type, source_id, remarks, created_at)
     VALUES (?, ?, ?, ?, ?, 'allocation', 'leave_allocation', ?, ?, ?)`,
  ).run(employeeId, leaveTypeId, fromDate, toDate, leaves, id, `Allocation #${id}`, now);
  return id;
}

export function assignPolicy(db, clock, { employeeId, policyId, fromDate, toDate }) {
  return transaction(db, () => {
    const emp = getEmployee(db, employeeId);
    const policy = getPolicy(db, policyId);
    if (policy.status !== 'Submitted') throw bad('Submit the policy before assigning it');
    if (!isDate(fromDate) || !isDate(toDate) || fromDate > toDate) throw bad('Enter a valid period');
    if (!ACTIVE_EMPLOYEE.includes(emp.status)) throw bad(`${emp.first_name} is ${emp.status}`);
    const plan = policyPlan(db, emp, policy, fromDate, toDate);
    if (plan.start > toDate) throw bad(`${emp.first_name} joins after this period`);
    const overlap = db.prepare(
      `SELECT id FROM leave_policy_assignments WHERE employee_id = ? AND status = 'Submitted' AND from_date <= ? AND to_date >= ?`,
    ).get(emp.id, toDate, fromDate);
    if (overlap) throw conflict(`${emp.first_name} already has a policy for an overlapping period (assignment #${overlap.id})`);
    const now = clock.now();
    const a = db.prepare(
      `INSERT INTO leave_policy_assignments (employee_id, policy_id, from_date, to_date, status, created_at) VALUES (?,?,?,?,'Submitted',?)`,
    ).run(emp.id, policy.id, fromDate, toDate, now);
    const aid = Number(a.lastInsertRowid);
    const allocations = [];
    for (const row of plan.rows) {
      if (row.amount <= 0) continue;
      allocations.push(insertAllocation(db, clock, { employeeId: emp.id, leaveTypeId: row.leaveTypeId, fromDate: plan.start, toDate, leaves: row.amount, policyAssignmentId: aid }));
    }
    audit(db, 'leave_policy_assignment', aid, 'submit', { employee: emp.id, policy: policy.id, prorated: plan.prorated });
    return { assignmentId: aid, plan, allocations };
  });
}

export function cancelPolicyAssignment(db, clock, id) {
  return transaction(db, () => {
    const a = db.prepare('SELECT * FROM leave_policy_assignments WHERE id = ?').get(Number(id));
    if (!a) throw notFound('Assignment not found');
    if (a.status === 'Cancelled') throw conflict('This assignment is already cancelled');
    const allocs = db.prepare(`SELECT * FROM leave_allocations WHERE policy_assignment_id = ? AND status = 'Submitted'`).all(a.id);
    for (const al of allocs) {
      const type = getLeaveType(db, al.leave_type_id);
      const after = ledgerBalance(db, al.employee_id, al.leave_type_id) - al.new_leaves;
      if (!type.allow_negative && after < 0) {
        throw conflict(`Cannot cancel: ${type.name_en} has already been used. Cancel those leave applications first.`);
      }
    }
    const now = clock.now();
    for (const al of allocs) {
      db.prepare(
        `INSERT INTO leave_ledger (employee_id, leave_type_id, from_date, to_date, leaves, transaction_type, source_type, source_id, remarks, created_at)
         VALUES (?, ?, ?, ?, ?, 'allocation_reversal', 'leave_allocation', ?, ?, ?)`,
      ).run(al.employee_id, al.leave_type_id, al.from_date, al.to_date, -al.new_leaves, al.id, `Reverse allocation #${al.id}`, now);
      db.prepare("UPDATE leave_allocations SET status = 'Cancelled' WHERE id = ?").run(al.id);
    }
    db.prepare("UPDATE leave_policy_assignments SET status = 'Cancelled' WHERE id = ?").run(a.id);
    audit(db, 'leave_policy_assignment', a.id, 'cancel', { reversed: allocs.length });
    return { cancelled: a.id, reversedAllocations: allocs.length };
  });
}

export function createAllocation(db, clock, { employeeId, leaveTypeId, fromDate, toDate, leaves }) {
  return transaction(db, () => {
    const emp = getEmployee(db, employeeId);
    if (!ACTIVE_EMPLOYEE.includes(emp.status)) throw bad(`${emp.first_name} is ${emp.status}`);
    if (!isDate(fromDate) || !isDate(toDate) || fromDate > toDate) throw bad('Enter a valid period');
    const n = Number(leaves);
    if (!(n > 0)) throw bad('Days must be greater than 0');
    const overlap = db.prepare(
      `SELECT id FROM leave_allocations WHERE employee_id = ? AND leave_type_id = ? AND status = 'Submitted' AND from_date <= ? AND to_date >= ?`,
    ).get(emp.id, Number(leaveTypeId), toDate, fromDate);
    if (overlap) throw conflict(`${emp.first_name} already has an allocation for this type in an overlapping period`);
    const id = insertAllocation(db, clock, { employeeId: emp.id, leaveTypeId: Number(leaveTypeId), fromDate, toDate, leaves: n });
    audit(db, 'leave_allocation', id, 'submit', { employee: emp.id });
    return { allocationId: id };
  });
}

/** Employees who may receive an allocation for the period: active, joined before the end, and not already allocated. */
export function eligibleForBulk(db, mode, f) {
  const where = [`e.status IN ('Active','On Notice')`, 'e.joining_date <= ?', '(e.relieving_date IS NULL OR e.relieving_date >= ?)'];
  const args = [f.toDate, f.fromDate];
  if (f.departmentId) { where.push('e.department_id = ?'); args.push(Number(f.departmentId)); }
  if (f.branchId) { where.push('e.branch_id = ?'); args.push(Number(f.branchId)); }
  if (f.designationId) { where.push('e.designation_id = ?'); args.push(Number(f.designationId)); }
  const emps = db.prepare(`SELECT e.* FROM employees e WHERE ${where.join(' AND ')} ORDER BY e.employee_number`).all(...args);
  const eligible = [];
  const skipped = [];
  for (const e of emps) {
    const taken = mode === 'policy'
      ? db.prepare(`SELECT id FROM leave_policy_assignments WHERE employee_id = ? AND status = 'Submitted' AND from_date <= ? AND to_date >= ?`).get(e.id, f.toDate, f.fromDate)
      : db.prepare(`SELECT id FROM leave_allocations WHERE employee_id = ? AND leave_type_id = ? AND status = 'Submitted' AND from_date <= ? AND to_date >= ?`).get(e.id, Number(f.leaveTypeId), f.toDate, f.fromDate);
    if (taken) skipped.push({ id: e.id, employee_number: e.employee_number, name: `${e.first_name} ${e.last_name}`.trim(), reason: 'Already has an allocation for this period' });
    else eligible.push(e);
  }
  return { eligible, skipped };
}

export function bulkPreview(db, f) {
  if (!isDate(f.fromDate) || !isDate(f.toDate) || f.fromDate > f.toDate) throw bad('Enter a valid period');
  if (f.mode === 'policy') {
    const policy = getPolicy(db, f.policyId);
    if (policy.status !== 'Submitted') throw bad('Submit the policy before using it in bulk allocation');
    const { eligible, skipped } = eligibleForBulk(db, 'policy', f);
    const rows = eligible.map((e) => {
      const plan = policyPlan(db, e, policy, f.fromDate, f.toDate);
      return { id: e.id, employee_number: e.employee_number, name: `${e.first_name} ${e.last_name}`.trim(), start: plan.start, prorated: plan.prorated, amounts: plan.rows, skippedTypes: plan.skipped };
    });
    return { mode: 'policy', rows, skipped };
  }
  if (f.mode === 'type') {
    const type = getLeaveType(db, f.leaveTypeId);
    const days = Number(f.days);
    if (!(days > 0)) throw bad('Days must be greater than 0');
    if (type.max_leaves_per_period > 0 && days > type.max_leaves_per_period) throw bad(`${type.name_en} allows at most ${type.max_leaves_per_period} days`);
    const { eligible, skipped } = eligibleForBulk(db, 'type', f);
    const rows = [];
    for (const e of eligible) {
      const maritalError = maritalEligibilityError(e, type);
      if (maritalError) skipped.push({ id: e.id, employee_number: e.employee_number, name: `${e.first_name} ${e.last_name}`.trim(), reason: maritalError });
      else rows.push({ id: e.id, employee_number: e.employee_number, name: `${e.first_name} ${e.last_name}`.trim(), amounts: [{ leaveTypeId: type.id, amount: days }] });
    }
    return { mode: 'type', rows, skipped };
  }
  throw bad('Choose a bulk mode');
}

/** Creates allocations for the selected eligible employees in one transaction. Re-running creates nothing new. */
export function bulkCommit(db, clock, f) {
  return transaction(db, () => {
    const preview = bulkPreview(db, f);
    const selected = f.employeeIds ? new Set(f.employeeIds.map(Number)) : null;
    const overrides = f.overrides ?? {};
    const created = [];
    for (const row of preview.rows) {
      if (selected && !selected.has(row.id)) continue;
      if (preview.mode === 'policy') {
        const r = assignPolicy(db, clock, { employeeId: row.id, policyId: f.policyId, fromDate: f.fromDate, toDate: f.toDate });
        created.push({ employeeId: row.id, assignmentId: r.assignmentId, allocations: r.allocations.length });
      } else {
        const days = overrides[row.id] != null ? Number(overrides[row.id]) : Number(f.days);
        const r = createAllocation(db, clock, { employeeId: row.id, leaveTypeId: f.leaveTypeId, fromDate: f.fromDate, toDate: f.toDate, leaves: days });
        created.push({ employeeId: row.id, allocationId: r.allocationId });
      }
    }
    return { created: created.length, items: created, skipped: preview.skipped.length };
  });
}

// ---------- ledger and block list ----------
export function ledgerRows(db, f = {}) {
  const where = [];
  const args = [];
  if (f.employeeId) { where.push('x.employee_id = ?'); args.push(Number(f.employeeId)); }
  if (f.leaveTypeId) { where.push('x.leave_type_id = ?'); args.push(Number(f.leaveTypeId)); }
  if (f.type) { where.push('x.transaction_type = ?'); args.push(f.type); }
  if (f.from) { where.push('x.to_date >= ?'); args.push(f.from); }
  if (f.to) { where.push('x.from_date <= ?'); args.push(f.to); }
  return db.prepare(
    `SELECT * FROM (
       SELECT l.*, e.employee_number, e.first_name || ' ' || e.last_name AS employee_name,
              t.name_en AS type_en, t.name_ar AS type_ar,
              SUM(l.leaves) OVER (PARTITION BY l.employee_id, l.leave_type_id ORDER BY l.id) AS running_balance
       FROM leave_ledger l
       JOIN employees e ON e.id = l.employee_id
       JOIN leave_types t ON t.id = l.leave_type_id
     ) x ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
     ORDER BY x.id DESC LIMIT 2000`,
  ).all(...args);
}

export const blockListService = {
  list(db) {
    return db.prepare('SELECT b.*, d.name_en AS department_en FROM leave_block_list b LEFT JOIN departments d ON d.id = b.department_id ORDER BY b.from_date DESC').all();
  },
  create(db, raw) {
    if (!isDate(raw.fromDate) || !isDate(raw.toDate) || raw.fromDate > raw.toDate) throw bad('Enter a valid period');
    const deptId = raw.departmentId ? Number(raw.departmentId) : null;
    if (deptId && !db.prepare('SELECT 1 FROM departments WHERE id = ?').get(deptId)) throw bad('Department not found');
    const r = db.prepare('INSERT INTO leave_block_list (from_date, to_date, department_id, reason) VALUES (?,?,?,?)').run(
      raw.fromDate, raw.toDate, deptId, String(raw.reason ?? '').trim().slice(0, 200),
    );
    return { id: Number(r.lastInsertRowid) };
  },
  remove(db, id) {
    db.prepare('DELETE FROM leave_block_list WHERE id = ?').run(Number(id));
    return { ok: true };
  },
};

export function listAssignments(db) {
  return db.prepare(
    `SELECT a.*, e.employee_number, e.first_name || ' ' || e.last_name AS employee_name, p.name AS policy_name,
            (SELECT COUNT(*) FROM leave_allocations al WHERE al.policy_assignment_id = a.id AND al.status = 'Submitted') AS allocation_count
     FROM leave_policy_assignments a
     JOIN employees e ON e.id = a.employee_id
     JOIN leave_policies p ON p.id = a.policy_id
     ORDER BY a.id DESC LIMIT 500`,
  ).all();
}
