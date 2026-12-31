import { transaction, audit, getSetting, queueEmail, notify } from './common.js';
import { isDate, addDays, dateRange, daysBetween, weekday } from '../core/dates.js';
import { bad, conflict, notFound } from '../core/errors.js';
import { PRESENT_CODES, statusLabel } from '../core/statuses.js';
import { fullName, employeeLabel } from './people.js';
import { isRecurringDayOff } from './dayoffs.js';
import { compCreditRemaining } from './leavesettings.js';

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
  return attachLeaveTypeScope(db, t);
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
/** Weekly off days: the company-wide setting (weekday numbers, 0 = Sunday). */
export function weekendFor(db) {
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

// ---------- leave-type audience (who the type is assigned to) ----------
/**
 * A leave type's audience is structured as:
 *   { employeeIds: number[], departmentIds: number[], maritalEligibility: 'Any'|'Single'|'Married' }
 * An empty employee/department list means "no restriction on that dimension" and
 * maritalEligibility 'Any' means no marital restriction. Every restriction that IS set
 * must be met (they combine). A listed department includes its sub-departments.
 * Stored relationally in leave_type_employees / leave_type_departments (schema v3).
 */

/** Attaches employee_ids / department_ids / eligibility / scope to a leave-type row. */
export function attachLeaveTypeScope(db, type) {
  if (!type) return type;
  const employeeIds = db.prepare('SELECT employee_id FROM leave_type_employees WHERE leave_type_id = ? ORDER BY employee_id').all(type.id).map((r) => Number(r.employee_id));
  const departmentIds = db.prepare('SELECT department_id FROM leave_type_departments WHERE leave_type_id = ? ORDER BY department_id').all(type.id).map((r) => Number(r.department_id));
  type.employee_ids = employeeIds;
  type.department_ids = departmentIds;
  type.eligibility = { employeeIds: [...employeeIds], departmentIds: [...departmentIds], maritalEligibility: type.marital_eligibility ?? 'Any' };
  type.scope = type.eligibility;
  return type;
}

/** Scopes for every leave type in one pass: Map<leaveTypeId, {employeeIds, departmentIds, maritalEligibility}>. */
export function leaveTypeScopes(db) {
  const map = new Map();
  for (const t of db.prepare('SELECT id, marital_eligibility FROM leave_types').all()) {
    map.set(Number(t.id), { employeeIds: [], departmentIds: [], maritalEligibility: t.marital_eligibility ?? 'Any' });
  }
  for (const r of db.prepare('SELECT leave_type_id, employee_id FROM leave_type_employees ORDER BY employee_id').all()) {
    map.get(Number(r.leave_type_id))?.employeeIds.push(Number(r.employee_id));
  }
  for (const r of db.prepare('SELECT leave_type_id, department_id FROM leave_type_departments ORDER BY department_id').all()) {
    map.get(Number(r.leave_type_id))?.departmentIds.push(Number(r.department_id));
  }
  return map;
}

/** The scope carried by a type row (already-attached arrays/objects win; otherwise read the join tables). */
function scopeOfType(db, type) {
  const maritalEligibility = type?.marital_eligibility ?? type?.eligibility?.maritalEligibility ?? type?.scope?.maritalEligibility ?? 'Any';
  let employeeIds = type?.employee_ids ?? type?.eligibility?.employeeIds ?? type?.employeeIds;
  let departmentIds = type?.department_ids ?? type?.eligibility?.departmentIds ?? type?.departmentIds;
  if ((employeeIds === undefined || departmentIds === undefined) && db && type?.id != null) {
    const attached = attachLeaveTypeScope(db, { id: type.id });
    employeeIds = employeeIds ?? attached.employee_ids;
    departmentIds = departmentIds ?? attached.department_ids;
  }
  return { employeeIds: [...new Set((employeeIds ?? []).map(Number))], departmentIds: [...new Set((departmentIds ?? []).map(Number))], maritalEligibility };
}

/** Department ids plus all their descendants (a listed department includes its sub-departments). */
export function departmentSubtreeIds(db, departmentIds) {
  const children = new Map();
  for (const d of db.prepare('SELECT id, parent_id FROM departments').all()) {
    if (d.parent_id != null) {
      if (!children.has(Number(d.parent_id))) children.set(Number(d.parent_id), []);
      children.get(Number(d.parent_id)).push(Number(d.id));
    }
  }
  const seen = new Set();
  const stack = [...(departmentIds ?? [])].map(Number);
  while (stack.length) {
    const id = stack.pop();
    if (seen.has(id)) continue;
    seen.add(id);
    for (const c of children.get(id) ?? []) stack.push(c);
  }
  return seen;
}

function assignedNames(db, table, ids, label) {
  if (!db || !ids?.length) return '';
  const marks = ids.map(() => '?').join(',');
  const rows = table === 'employees'
    ? db.prepare(`SELECT title, first_name, middle_name, last_name, family_name FROM employees WHERE id IN (${marks})`).all(...ids)
    : db.prepare(`SELECT name_en FROM departments WHERE id IN (${marks})`).all(...ids);
  return rows.map((r) => (label === 'employee' ? employeeLabel(r) : r.name_en)).filter(Boolean).join(', ');
}

/**
 * Full audience eligibility of a leave type for an employee: assigned-employee list,
 * assigned-department list (including sub-departments) and marital status. Each set
 * restriction must pass. Returns an error message, or null when eligible.
 */
export function leaveTypeEligibilityError(db, emp, type) {
  if (!emp || !type) return 'Choose an employee and a leave type';
  const scope = scopeOfType(db, type);
  if (scope.employeeIds.length && !scope.employeeIds.includes(Number(emp.id))) {
    const names = assignedNames(db, 'employees', scope.employeeIds, 'employee');
    return `This leave type is only available to assigned employees${names ? ` (${names})` : ''}, and ${emp.first_name} is not assigned to it`;
  }
  if (scope.departmentIds.length) {
    const allowed = db ? departmentSubtreeIds(db, scope.departmentIds) : new Set(scope.departmentIds);
    if (!allowed.has(Number(emp.department_id))) {
      const names = assignedNames(db, 'departments', scope.departmentIds, 'department');
      return `This leave type is only available to assigned departments${names ? ` (${names})` : ''}, and ${emp.first_name} is not in an assigned department`;
    }
  }
  return maritalEligibilityError(emp, type);
}

export const eligibilityError = leaveTypeEligibilityError;
export const isEligibleForLeaveType = (db, emp, type) => !leaveTypeEligibilityError(db, emp, type);

/** Non-working status of a single day: 'weekly_off' when the company weekly-off setting covers it, else null. */
export function nonWorkingReason(db, emp, date) {
  if (weekendFor(db).includes(weekday(date))) return 'weekly_off';
  if (emp && isRecurringDayOff(db, emp, date)) return 'employee_off';
  return null;
}

/**
 * Counts leave days. Weekly off days are never counted.
 * A half-day date counts 0.5.
 */
export function calcLeaveDays({ from, to, halfDay, halfDate, weekendDays, isEmployeeOff = null }) {
  const breakdown = [];
  let days = 0;
  for (const d of dateRange(from, to)) {
    if (weekendDays.includes(weekday(d))) {
      breakdown.push({ date: d, value: 0, reason: 'weekly_off' });
      continue;
    }
    if (isEmployeeOff && isEmployeeOff(d)) {
      breakdown.push({ date: d, value: 0, reason: 'employee_off' });
      continue;
    }
    const isHalf = halfDay && d === halfDate;
    const value = isHalf ? 0.5 : 1;
    days += value;
    breakdown.push({ date: d, value, reason: isHalf ? 'half_day' : 'working' });
  }
  return { days, breakdown };
}

// ---------- ledger balances ----------
const roundDays = (n) => Math.round(n * 100) / 100;

/** Submitted allocation periods for one employee + leave type, oldest first. */
export function allocationPeriods(db, employeeId, leaveTypeId) {
  return db.prepare(
    `SELECT * FROM leave_allocations
     WHERE employee_id = ? AND leave_type_id = ? AND status = 'Submitted'
     ORDER BY from_date, id`,
  ).all(employeeId, leaveTypeId);
}

function allocationForDate(allocations, date) {
  // Latest-starting covering period wins deterministically if legacy data overlaps.
  return [...allocations]
    .filter((a) => a.from_date <= date && date <= a.to_date)
    .sort((x, y) => y.from_date.localeCompare(x.from_date) || x.to_date.localeCompare(y.to_date) || x.id - y.id)[0] ?? null;
}

function applicationBreakdown(db, app) {
  return calcLeaveDays({
    from: app.from_date, to: app.to_date,
    halfDay: !!app.half_day, halfDate: app.half_day_date,
    weekendDays: weekendFor(db),
    isEmployeeOff: (d) => isRecurringDayOff(db, app.employee_id, d) !== null,
  });
}

function overlapDays(breakdown, alloc) {
  return breakdown.reduce((sum, d) => sum + (d.date >= alloc.from_date && d.date <= alloc.to_date ? d.value : 0), 0);
}

/**
 * Balances per allocation period. A grant only counts inside its own period, and
 * application debits are apportioned across periods by working days, so a 2027
 * grant can never cover 2026 leave and an unused 2026 balance cannot leak into 2027
 * unless a carry_forward ledger row posts it into the later period.
 */
export function periodBalances(db, employeeId, leaveTypeId, { excludeApplicationId = 0 } = {}) {
  const allocations = allocationPeriods(db, employeeId, leaveTypeId);
  const periods = allocations.map((a) => ({
    allocationId: a.id, fromDate: a.from_date, toDate: a.to_date,
    total: 0, used: 0, expired: 0, other: 0, balance: 0, pending: 0, available: 0,
  }));
  const byId = new Map(periods.map((p) => [p.allocationId, p]));
  const apps = new Map(db.prepare('SELECT * FROM leave_applications WHERE employee_id = ? AND leave_type_id = ?').all(employeeId, leaveTypeId).map((a) => [a.id, a]));
  const rows = db.prepare('SELECT * FROM leave_ledger WHERE employee_id = ? AND leave_type_id = ? ORDER BY id').all(employeeId, leaveTypeId);
  for (const row of rows) {
    if (row.transaction_type === 'application' || row.transaction_type === 'application_reversal') {
      const app = apps.get(Number(row.source_id));
      const segmentAlloc = allocationForDate(allocations, row.from_date);
      if (segmentAlloc && row.from_date >= segmentAlloc.from_date && row.to_date <= segmentAlloc.to_date) {
        byId.get(segmentAlloc.id).used -= row.leaves;
      } else if (app) {
        const bd = applicationBreakdown(db, app);
        const totalDays = bd.days || Math.abs(row.leaves) || 1;
        for (const alloc of allocations) {
          const share = overlapDays(bd.breakdown, alloc);
          if (share > 0) byId.get(alloc.id).used -= row.leaves * (share / totalDays);
        }
      }
      continue;
    }
    const alloc = allocationForDate(allocations, row.from_date);
    if (!alloc) continue;
    const p = byId.get(alloc.id);
    if (row.transaction_type === 'expiry') p.expired -= row.leaves;
    else if (row.transaction_type === 'adjustment' || row.transaction_type === 'encashment') p.other += row.leaves;
    else p.total += row.leaves; // allocation / allocation_reversal / carry_forward
  }
  for (const app of apps.values()) {
    if (app.status !== 'Open' || app.id === Number(excludeApplicationId)) continue;
    if (app.comp_credit_id) continue; // funded by a comp credit, never by the ledger (A-15)
    const bd = applicationBreakdown(db, app);
    for (const alloc of allocations) byId.get(alloc.id).pending += overlapDays(bd.breakdown, alloc);
  }
  for (const p of periods) {
    p.total = roundDays(p.total); p.used = roundDays(p.used); p.expired = roundDays(p.expired);
    p.other = roundDays(p.other); p.pending = roundDays(p.pending);
    p.balance = roundDays(p.total - p.used - p.expired + p.other);
    p.available = roundDays(p.balance - p.pending);
  }
  return periods;
}

/** Balance = sum of all ledger entries. */
export function ledgerBalance(db, employeeId, leaveTypeId) {
  return db
    .prepare('SELECT COALESCE(SUM(leaves), 0) AS v FROM leave_ledger WHERE employee_id = ? AND leave_type_id = ?')
    .get(employeeId, leaveTypeId).v;
}

export function pendingDays(db, employeeId, leaveTypeId, excludeId = 0) {
  return db
    .prepare(`SELECT COALESCE(SUM(total_days), 0) AS v FROM leave_applications
              WHERE employee_id = ? AND leave_type_id = ? AND status = 'Open' AND id <> ? AND comp_credit_id IS NULL`)
    .get(employeeId, leaveTypeId, excludeId).v;
}

export function leaveSummary(db, employeeId) {
  const emp = getEmployee(db, employeeId);
  const scopes = leaveTypeScopes(db);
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
    const periods = periodBalances(db, emp.id, t.id);
    const scope = scopes.get(Number(t.id)) ?? { employeeIds: [], departmentIds: [], maritalEligibility: t.marital_eligibility ?? 'Any' };
    const scopedType = { ...t, employee_ids: scope.employeeIds, department_ids: scope.departmentIds };
    const eligError = leaveTypeEligibilityError(db, emp, scopedType);
    const maritalError = maritalEligibilityError(emp, t);
    return {
      leaveTypeId: t.id,
      nameEn: t.name_en,
      nameAr: t.name_ar,
      color: t.color,
      maritalEligibility: scope.maritalEligibility,
      employeeIds: scope.employeeIds,
      departmentIds: scope.departmentIds,
      eligibility: scope,
      scope,
      eligible: !eligError,
      eligibilityError: eligError,
      maritalError,
      isLwp: !!t.is_lwp,
      total: s.total,
      used: s.used,
      expired: s.expired,
      other: s.other,
      pending,
      periods,
      balance: s.balance,
      available: s.balance - pending,
      selectable: !eligError && (!!t.is_lwp || !!t.allow_negative || periods.some((p) => p.available > 0)),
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
export const MAX_LEAVE_RANGE_DAYS = 732;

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
  else if (daysBetween(from, to) + 1 > MAX_LEAVE_RANGE_DAYS) {
    // Checked before any day-by-day work: a range to year 9999 once processed
    // ~2.9M days (and a DB query per day) and stalled the whole server (A-09).
    errors.push(`Leave range is too long (maximum ${MAX_LEAVE_RANGE_DAYS} days)`);
  }
  if (!ACTIVE_EMPLOYEE.includes(emp.status)) errors.push(`${emp.first_name} is ${emp.status}, so leave cannot be applied`);
  if (!type.is_active) errors.push('This leave type is inactive');
  if (errors.length) return { errors, warnings, emp, type };

  const eligibilityError = leaveTypeEligibilityError(db, emp, type);
  if (eligibilityError) errors.push(eligibilityError);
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

  const weekendDays = weekendFor(db);
  const validHalf = isHalf && isDate(halfDate) && halfDate >= from && halfDate <= to;
  const calc = calcLeaveDays({ from, to, halfDay: validHalf, halfDate, weekendDays, isEmployeeOff: (d) => isRecurringDayOff(db, emp, d) !== null });
  if (calc.days <= 0) errors.push('No working days in this range (weekly offs are excluded)');
  if (validHalf) {
    const hb = calc.breakdown.find((b) => b.date === halfDate);
    if (hb && hb.value === 0) errors.push(hb.reason === 'employee_off' ? 'The half-day date is the employee’s recurring day off' : 'The half-day date is a weekly off');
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

  const assignedApproverId = resolveApprover(db, emp);
  const approverId = input.approverId != null && input.approverId !== '' ? Number(input.approverId) : assignedApproverId;
  if (!approverId) {
    if (getSetting(db, 'leave_approver_required') === '1') errors.push('No approver: set a leave approver, a manager, or a department head');
  } else if (approverId === emp.id && getSetting(db, 'leave_prohibit_self_approval') === '1') {
    errors.push('Self-approval is not allowed');
  } else if (assignedApproverId && approverId !== assignedApproverId) {
    const assigned = db.prepare('SELECT title, first_name, middle_name, last_name, family_name FROM employees WHERE id = ?').get(assignedApproverId);
    const who = assigned ? employeeLabel(assigned) : 'the assigned approver';
    errors.push(`Only the assigned approver (${who}) can decide this application`);
  }

  let compCredit = null;
  if (input.compCreditId) {
    compCredit = db.prepare('SELECT * FROM employee_comp_credits WHERE id = ?').get(Number(input.compCreditId));
    if (!compCredit || compCredit.employee_id !== emp.id) errors.push('Compensatory credit not found for this employee');
    else {
      // Partial consumption (A-14): a 1-day credit can fund two half days. Remaining
      // also subtracts other open applications' reservations, so one credit cannot
      // be promised to two requests at submit time.
      const remaining = compCreditRemaining(db, compCredit, Number(input.id ?? 0));
      if (remaining <= 0) errors.push('This compensatory credit was already used');
      else if (calc.days > remaining) errors.push(`Compensatory credit covers ${remaining} day(s); this leave needs ${calc.days}`);
    }
  }
  const balanceBefore = ledgerBalance(db, emp.id, type.id);
  const pending = pendingDays(db, emp.id, type.id, Number(input.id ?? 0));
  const periods = periodBalances(db, emp.id, type.id, { excludeApplicationId: Number(input.id ?? 0) });
  const allocations = allocationPeriods(db, emp.id, type.id);
  const requestedByAlloc = new Map();
  const uncovered = [];
  for (const day of calc.breakdown) {
    if (!day.value) continue;
    const alloc = allocationForDate(allocations, day.date);
    if (alloc) requestedByAlloc.set(alloc.id, (requestedByAlloc.get(alloc.id) ?? 0) + day.value);
    else uncovered.push(day.date);
  }
  const periodChecks = periods.map((p) => ({ ...p, requested: roundDays(requestedByAlloc.get(p.allocationId) ?? 0) }));
  if (!type.is_lwp && !type.allow_negative && !compCredit) {
    if (uncovered.length) {
      const msg = `No ${type.name_en} allocation covers ${uncovered[0]}${uncovered.length > 1 ? ` (${uncovered.length} day(s) uncovered)` : ''} for this leave`;
      if (mode === 'approve') errors.push(msg);
      else warnings.push(`${msg}. Approval will be refused.`);
    }
    for (const p of periodChecks) {
      if (p.requested > p.available) {
        const msg = `Insufficient balance for ${type.name_en} (${p.fromDate} to ${p.toDate}): ${p.available} day(s) available, ${p.requested} requested`;
        if (mode === 'approve') errors.push(msg);
        else warnings.push(msg);
      }
    }
    if (mode === 'submit' && !periodChecks.length && balanceBefore - pending < calc.days) {
      warnings.push(`Only ${balanceBefore - pending} day(s) available; this application needs ${calc.days}. Approval will be refused.`);
    }
  }
  return {
    errors,
    warnings,
    emp,
    type,
    calc,
    approverId,
    assignedApproverId,
    periods: periodChecks,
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
           reason, approver_id, comp_credit_id, status, posting_date, created_at, updated_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,'Open',?,?,?)`,
      )
      .run(v.emp.id, v.type.id, input.fromDate, input.toDate, input.halfDay ? 1 : 0, halfDate, v.calc.days,
        String(input.reason ?? '').slice(0, 500), v.approverId, input.compCreditId ? Number(input.compCreditId) : null, clock.today(), now, now);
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
  const emp = getEmployee(db, app.employee_id);
  const expected = app.approver_id ?? resolveApprover(db, emp);
  if (expected && approverId !== expected) {
    const assigned = getEmployee(db, expected);
    throw bad(`Only the assigned approver (${employeeLabel(assigned)}) can decide this application`);
  }
}

export function approveLeave(db, clock, id, { approverId, note = '', actor = null }) {
  return transaction(db, () => {
    const app = getApplication(db, id);
    assertDecidable(db, app, Number(approverId));
    const emp = getEmployee(db, app.employee_id);
    const type = getLeaveType(db, app.leave_type_id);
    const v = validateApplication(db, clock, { ...app, employeeId: app.employee_id, leaveTypeId: app.leave_type_id, halfDay: !!app.half_day, halfDayDate: app.half_day_date, fromDate: app.from_date, toDate: app.to_date, id: app.id, approverId, compCreditId: app.comp_credit_id ?? null }, 'approve');
    if (v.errors.length) throw conflict(v.errors[0], v.errors);
    const balance = ledgerBalance(db, emp.id, type.id);
    if (!app.comp_credit_id && !type.is_lwp && !type.allow_negative && balance < v.calc.days) {
      throw conflict(`Insufficient balance: ${balance} day(s) available, ${v.calc.days} requested`, { balance, requested: v.calc.days });
    }
    const now = new Date().toISOString();
    const allocations = allocationPeriods(db, emp.id, type.id);
    const segments = [];
    for (const day of v.calc.breakdown) {
      if (!day.value) continue;
      const alloc = allocationForDate(allocations, day.date);
      const key = alloc ? alloc.id : 0;
      const lastSeg = segments[segments.length - 1];
      if (lastSeg && lastSeg.key === key) { lastSeg.to = day.date; lastSeg.days = roundDays(lastSeg.days + day.value); }
      else segments.push({ key, from: day.date, to: day.date, days: day.value });
    }
    if (!segments.length) segments.push({ key: 0, from: app.from_date, to: app.to_date, days: v.calc.days });
    if (!app.comp_credit_id) {
      for (const seg of segments) {
        db.prepare(
          `INSERT INTO leave_ledger (employee_id, leave_type_id, from_date, to_date, leaves, transaction_type, source_type, source_id, remarks, created_at)
           VALUES (?, ?, ?, ?, ?, 'application', 'leave_application', ?, ?, ?)`,
        ).run(emp.id, type.id, seg.from, seg.to, -seg.days, app.id, `Leave #${app.id}`, now);
      }
    }
    applyLeaveToAttendance(db, app, v.calc, emp, now);
    // A-16: the recalculated total replaces the stored one, so the application,
    // the ledger debits above and the balance always agree after approval.
    db.prepare(
      `UPDATE leave_applications SET status = 'Approved', total_days = ?, decided_by = ?, decided_at = ?, decision_note = ?, approver_id = ?, updated_at = ? WHERE id = ?`,
    ).run(v.calc.days, approverId, now, String(note).slice(0, 500), approverId, now, app.id);
    if (app.comp_credit_id) {
      const credit = db.prepare('SELECT * FROM employee_comp_credits WHERE id = ?').get(app.comp_credit_id);
      if (!credit) throw conflict('Compensatory credit not found');
      const remaining = compCreditRemaining(db, credit, app.id);
      if (v.calc.days > remaining) throw conflict(`Compensatory credit covers ${remaining} day(s); this leave needs ${v.calc.days}`);
      const usedDays = roundDays(Number(credit.used_days ?? 0) + v.calc.days);
      db.prepare('UPDATE employee_comp_credits SET used_days = ?, used_application_id = COALESCE(used_application_id, ?), used_at = COALESCE(used_at, ?) WHERE id = ?')
        .run(usedDays, app.id, now, credit.id);
    }
    audit(db, 'leave_application', app.id, 'approve', { by: approverId, actor, days: v.calc.days, compCreditId: app.comp_credit_id ?? null });
    const updated = getApplication(db, app.id);
    notifyEmployee(db, updated, 'Approved');
    return updated;
  });
}

export function rejectLeave(db, clock, id, { approverId, note = '', actor = null }) {
  return transaction(db, () => {
    const app = getApplication(db, id);
    assertDecidable(db, app, Number(approverId));
    if (!String(note).trim()) throw bad('Give a reason for rejecting');
    const now = new Date().toISOString();
    db.prepare(`UPDATE leave_applications SET status = 'Rejected', decided_by = ?, decided_at = ?, decision_note = ?, updated_at = ? WHERE id = ?`)
      .run(approverId, now, String(note).slice(0, 500), now, app.id);
    audit(db, 'leave_application', app.id, 'reject', { by: approverId, actor });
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
      const debits = db.prepare(
        `SELECT from_date, to_date, leaves FROM leave_ledger
         WHERE transaction_type = 'application' AND source_type = 'leave_application' AND source_id = ? ORDER BY id`,
      ).all(app.id);
      const reversals = app.comp_credit_id ? [] : debits.length ? debits : [{ from_date: app.from_date, to_date: app.to_date, leaves: -app.total_days }];
      for (const d of reversals) {
        db.prepare(
          `INSERT INTO leave_ledger (employee_id, leave_type_id, from_date, to_date, leaves, transaction_type, source_type, source_id, remarks, created_at)
           VALUES (?, ?, ?, ?, ?, 'application_reversal', 'leave_application', ?, ?, ?)`,
        ).run(app.employee_id, app.leave_type_id, d.from_date, d.to_date, -d.leaves, app.id, `Cancel leave #${app.id}`, now);
      }
      attendanceChanged = reverseLeaveAttendance(db, app.id, now);
      if (app.comp_credit_id) {
        const credit = db.prepare('SELECT * FROM employee_comp_credits WHERE id = ?').get(app.comp_credit_id);
        if (credit) {
          const restored = Math.max(0, roundDays(Number(credit.used_days ?? 0) - Number(app.total_days ?? 0)));
          const other = db.prepare("SELECT id FROM leave_applications WHERE comp_credit_id = ? AND status = 'Approved' AND id <> ? ORDER BY id DESC LIMIT 1").get(app.comp_credit_id, app.id);
          db.prepare('UPDATE employee_comp_credits SET used_days = ?, used_application_id = ?, used_at = ? WHERE id = ?')
            .run(restored, other?.id ?? null, other ? credit.used_at : null, credit.id);
        }
      }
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
    `SELECT a.*, e.employee_number, e.title, e.first_name, e.middle_name, e.last_name, e.family_name, e.full_name_ar,
            replace(replace(trim(e.first_name || ' ' || e.middle_name || ' ' || e.last_name || ' ' || e.family_name), '  ', ' '), '  ', ' ') AS employee_name, e.department_id,
            t.name_en AS type_en, t.name_ar AS type_ar, t.color,
            ap.title AS approver_title,
            CASE WHEN trim(COALESCE(ap.title, '')) <> '' THEN trim(ap.title) || ' \u00b7 ' || replace(replace(trim(ap.first_name || ' ' || ap.middle_name || ' ' || ap.last_name || ' ' || ap.family_name), '  ', ' '), '  ', ' ')
                 ELSE replace(replace(trim(ap.first_name || ' ' || ap.middle_name || ' ' || ap.last_name || ' ' || ap.family_name), '  ', ' '), '  ', ' ') END AS approver_name
     FROM leave_applications a
     JOIN employees e ON e.id = a.employee_id
     JOIN leave_types t ON t.id = a.leave_type_id
     LEFT JOIN employees ap ON ap.id = a.approver_id
     ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
     ORDER BY a.from_date DESC, a.id DESC LIMIT ?`,
  ).all(...args, (f.limit === 0 || f.limit === '0') ? -1 : Math.min(Math.max(Number(f.limit) || 1000, 1), 100000));
}

// ---------- leave types ----------
const TYPE_FIELDS = {
  maxLeavesPerPeriod: 'max_leaves_per_period', applicableAfterDays: 'applicable_after_days', maxContinuousDays: 'max_continuous_days',
  isLwp: 'is_lwp', isOptional: 'is_optional', isCompensatory: 'is_compensatory',
  allowNegative: 'allow_negative', allowHalfDay: 'allow_half_day', carryForward: 'carry_forward', carryForwardMax: 'carry_forward_max',
  carryForwardExpiryDays: 'carry_forward_expiry_days', earnedLeave: 'earned_leave', earnedFrequency: 'earned_frequency',
  encashable: 'encashable', color: 'color', icon: 'icon', isActive: 'is_active', maritalEligibility: 'marital_eligibility',
};

/** Flat view of a leave-type input: a nested `eligibility`/`scope` object fills any flat fields it carries. */
function effectiveTypeRaw(raw) {
  const eff = { ...(raw ?? {}) };
  const structured = (raw?.eligibility && typeof raw.eligibility === 'object' ? raw.eligibility : raw?.scope && typeof raw.scope === 'object' ? raw.scope : null);
  if (structured) {
    if (eff.maritalEligibility === undefined && structured.maritalEligibility !== undefined) eff.maritalEligibility = structured.maritalEligibility;
    if (eff.maritalEligibility === undefined && structured.marital !== undefined) eff.maritalEligibility = structured.marital;
  }
  return eff;
}

function idList(value, label) {
  if (value === undefined) return undefined;
  if (value === null) return [];
  if (!Array.isArray(value)) throw bad(`${label} must be a list of ids`);
  const ids = [];
  for (const item of value) {
    const rawId = item && typeof item === 'object' ? item.id ?? item.employeeId ?? item.departmentId : item;
    const n = Number(rawId);
    if (!Number.isInteger(n) || n <= 0) throw bad(`Invalid ${label} id`);
    if (!ids.includes(n)) ids.push(n);
  }
  return ids;
}

/**
 * Reads the employee/department assignment lists from an input, accepting the flat
 * fields (employeeIds / departmentIds) or a structured eligibility/scope object
 * ({ employeeIds, departmentIds } / { employees, departments }). `undefined` means
 * "not mentioned" (keep the current assignment on update); [] means "clear it".
 */
function scopeInput(raw) {
  const structured = (raw?.eligibility && typeof raw.eligibility === 'object' ? raw.eligibility : raw?.scope && typeof raw.scope === 'object' ? raw.scope : {});
  const pick = (...vals) => vals.find((v) => v !== undefined);
  return {
    employeeIds: idList(pick(raw?.employeeIds, raw?.eligibleEmployeeIds, raw?.applicableEmployeeIds, raw?.assignedEmployeeIds, structured.employeeIds, structured.employees, raw?.employees), 'employee'),
    departmentIds: idList(pick(raw?.departmentIds, raw?.eligibleDepartmentIds, raw?.applicableDepartmentIds, raw?.assignedDepartmentIds, structured.departmentIds, structured.departments, raw?.departments), 'department'),
  };
}

/** Resolves the scope to store, validating that every referenced employee/department exists. */
function resolveScope(db, raw, baseType = null) {
  const input = scopeInput(raw);
  const baseScope = baseType ? scopeOfType(db, baseType) : { employeeIds: [], departmentIds: [] };
  const employeeIds = input.employeeIds !== undefined ? input.employeeIds : baseScope.employeeIds;
  const departmentIds = input.departmentIds !== undefined ? input.departmentIds : baseScope.departmentIds;
  for (const id of employeeIds) {
    if (!db.prepare('SELECT 1 FROM employees WHERE id = ?').get(id)) throw bad(`Employee ${id} not found`);
  }
  for (const id of departmentIds) {
    if (!db.prepare('SELECT 1 FROM departments WHERE id = ?').get(id)) throw bad(`Department ${id} not found`);
  }
  return { employeeIds, departmentIds };
}

function replaceScope(db, leaveTypeId, scope) {
  db.prepare('DELETE FROM leave_type_employees WHERE leave_type_id = ?').run(leaveTypeId);
  db.prepare('DELETE FROM leave_type_departments WHERE leave_type_id = ?').run(leaveTypeId);
  const insEmp = db.prepare('INSERT INTO leave_type_employees (leave_type_id, employee_id) VALUES (?, ?)');
  for (const id of scope.employeeIds) insEmp.run(leaveTypeId, id);
  const insDept = db.prepare('INSERT INTO leave_type_departments (leave_type_id, department_id) VALUES (?, ?)');
  for (const id of scope.departmentIds) insDept.run(leaveTypeId, id);
}

function typeValues(raw, base = {}) {
  const eff = effectiveTypeRaw(raw);
  const v = {};
  for (const col of ['name_en', 'name_ar', ...Object.values(TYPE_FIELDS)]) {
    if (base[col] !== undefined) v[col] = base[col];
  }
  if (eff.nameEn !== undefined) v.name_en = String(eff.nameEn).trim().slice(0, 120);
  if (eff.nameAr !== undefined) v.name_ar = String(eff.nameAr).trim().slice(0, 120);
  for (const [k, col] of Object.entries(TYPE_FIELDS)) {
    if (eff[k] === undefined) continue;
    if (['isLwp', 'isOptional', 'isCompensatory', 'allowNegative', 'allowHalfDay', 'carryForward', 'earnedLeave', 'encashable', 'isActive'].includes(k)) v[col] = eff[k] ? 1 : 0;
    else if (k === 'maritalEligibility') {
      const elig = String(eff[k] ?? 'Any').trim();
      if (!['Any', 'Single', 'Married'].includes(elig)) throw bad('Marital eligibility must be Any, Single or Married');
      v[col] = elig;
    }
    else if (['color', 'icon', 'earnedFrequency'].includes(k)) v[col] = String(eff[k]).slice(0, 40);
    else {
      const n = Number(eff[k]);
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
    const scopes = leaveTypeScopes(db);
    return db.prepare('SELECT * FROM leave_types ORDER BY name_en').all().map((t) => {
      const scope = scopes.get(Number(t.id)) ?? { employeeIds: [], departmentIds: [], maritalEligibility: t.marital_eligibility ?? 'Any' };
      t.employee_ids = scope.employeeIds;
      t.department_ids = scope.departmentIds;
      t.eligibility = scope;
      t.scope = scope;
      return t;
    });
  },
  create(db, raw) {
    return transaction(db, () => {
      const v = typeValues(raw, { name_ar: '' });
      const scope = resolveScope(db, raw, null);
      if (db.prepare('SELECT 1 FROM leave_types WHERE name_en = ?').get(v.name_en)) throw conflict(`Leave type "${v.name_en}" already exists`);
      const cols = Object.keys(v);
      const r = db.prepare(`INSERT INTO leave_types (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`).run(...cols.map((c) => v[c]));
      const id = Number(r.lastInsertRowid);
      replaceScope(db, id, scope);
      return getLeaveType(db, id);
    });
  },
  update(db, id, raw) {
    return transaction(db, () => {
      const cur = getLeaveType(db, id);
      const v = typeValues(raw, cur);
      const scope = resolveScope(db, raw, cur);
      const cols = Object.keys(v).filter((c) => c !== 'id');
      db.prepare(`UPDATE leave_types SET ${cols.map((c) => `${c} = ?`).join(', ')} WHERE id = ?`).run(...cols.map((c) => v[c]), cur.id);
      replaceScope(db, cur.id, scope);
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
 * one. Leave types whose audience (assigned employees / departments / marital status)
 * does not include the employee are not allocated: they are listed in `skipped`.
 */
export function policyPlan(db, emp, policy, fromDate, toDate) {
  const start = emp.joining_date > fromDate ? emp.joining_date : fromDate;
  const prorated = start !== fromDate;
  const frac = (daysBetween(start, toDate) + 1) / (daysBetween(fromDate, toDate) + 1);
  const rows = db.prepare(
    `SELECT r.leave_type_id, r.annual_allocation, r.annual_allocation_married, t.marital_eligibility, t.name_en
     FROM leave_policy_rows r JOIN leave_types t ON t.id = r.leave_type_id WHERE r.policy_id = ?`,
  ).all(policy.id);
  const scopes = leaveTypeScopes(db);
  const out = [];
  const skipped = [];
  for (const r of rows) {
    const scope = scopes.get(Number(r.leave_type_id)) ?? { employeeIds: [], departmentIds: [], maritalEligibility: r.marital_eligibility ?? 'Any' };
    const typeLike = { id: r.leave_type_id, name_en: r.name_en, marital_eligibility: r.marital_eligibility, employee_ids: scope.employeeIds, department_ids: scope.departmentIds };
    const eligError = leaveTypeEligibilityError(db, emp, typeLike);
    if (eligError) {
      skipped.push({
        leaveTypeId: r.leave_type_id, nameEn: r.name_en, maritalEligibility: scope.maritalEligibility,
        employeeIds: scope.employeeIds, departmentIds: scope.departmentIds, eligibility: scope, scope, reason: eligError,
      });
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

/** Finds a grant that would double-entitle one leave type: a direct/policy allocation, or a submitted policy assignment whose rows grant this type. */
function allocationConflict(db, { employeeId, leaveTypeId, fromDate, toDate, excludeAssignmentId = 0 }) {
  const alloc = db.prepare(
    `SELECT id, from_date, to_date, policy_assignment_id FROM leave_allocations
     WHERE employee_id = ? AND leave_type_id = ? AND status = 'Submitted' AND from_date <= ? AND to_date >= ? ORDER BY id LIMIT 1`,
  ).get(employeeId, leaveTypeId, toDate, fromDate);
  if (alloc) return { kind: alloc.policy_assignment_id ? 'assignment' : 'allocation', id: alloc.policy_assignment_id ?? alloc.id, fromDate: alloc.from_date, toDate: alloc.to_date };
  const assignments = db.prepare(
    `SELECT id, from_date, to_date FROM leave_policy_assignments
     WHERE employee_id = ? AND status = 'Submitted' AND id <> ? AND from_date <= ? AND to_date >= ? ORDER BY id`,
  ).all(employeeId, Number(excludeAssignmentId ?? 0), toDate, fromDate);
  for (const a of assignments) {
    const row = db.prepare(
      'SELECT annual_allocation, annual_allocation_married FROM leave_policy_rows WHERE policy_id = ? AND leave_type_id = ?',
    ).get(a.id ? db.prepare('SELECT policy_id FROM leave_policy_assignments WHERE id = ?').get(a.id).policy_id : null, leaveTypeId);
    if (row && (row.annual_allocation > 0 || row.annual_allocation_married > 0)) {
      return { kind: 'assignment', id: a.id, fromDate: a.from_date, toDate: a.to_date };
    }
  }
  return null;
}

function assertNoAllocationOverlap(db, { employeeId, leaveTypeId, fromDate, toDate, excludeAssignmentId = 0 }) {
  const c = allocationConflict(db, { employeeId, leaveTypeId, fromDate, toDate, excludeAssignmentId });
  if (!c) return;
  const emp = getEmployee(db, employeeId);
  const type = getLeaveType(db, leaveTypeId);
  if (c.kind === 'allocation') {
    throw conflict(`${employeeLabel(emp)} already has a ${type.name_en} allocation for an overlapping period (allocation #${c.id}, ${c.fromDate} to ${c.toDate})`);
  }
  throw conflict(`${employeeLabel(emp)} already has a policy allocation for ${type.name_en} in an overlapping period (assignment #${c.id}, ${c.fromDate} to ${c.toDate})`);
}

function insertAllocation(db, clock, { employeeId, leaveTypeId, fromDate, toDate, leaves, policyAssignmentId = null }) {
  const type = getLeaveType(db, leaveTypeId);
  const emp = getEmployee(db, employeeId);
  const eligError = leaveTypeEligibilityError(db, emp, type);
  if (eligError) throw bad(eligError);
  if (type.max_leaves_per_period > 0 && leaves > type.max_leaves_per_period) {
    throw bad(`${type.name_en} allows at most ${type.max_leaves_per_period} days per period`);
  }
  assertNoAllocationOverlap(db, { employeeId, leaveTypeId, fromDate, toDate, excludeAssignmentId: policyAssignmentId ?? 0 });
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
    for (const row of plan.rows) {
      if (row.amount > 0) assertNoAllocationOverlap(db, { employeeId: emp.id, leaveTypeId: row.leaveTypeId, fromDate: plan.start, toDate });
    }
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
      const period = periodBalances(db, al.employee_id, al.leave_type_id).find((p) => p.allocationId === al.id);
      const after = (period ? period.balance : ledgerBalance(db, al.employee_id, al.leave_type_id)) - al.new_leaves;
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

/**
 * Reverses a direct (non-entitlement) allocation with an audited allocation_reversal
 * ledger entry (A-08). Refused once part of the grant has been used, mirroring
 * policy-assignment cancellation. Entitlement-created grants must be changed via
 * the entitlement rule instead, or the next sync would simply recreate them.
 */
export function reverseAllocation(db, clock, id) {
  return transaction(db, () => {
    const alloc = db.prepare('SELECT * FROM leave_allocations WHERE id = ?').get(Number(id));
    if (!alloc) throw notFound('Allocation not found');
    if (alloc.status !== 'Submitted') throw conflict('This allocation is already cancelled');
    const managed = db.prepare(
      "SELECT 1 FROM leave_ledger WHERE source_type = 'leave_allocation' AND source_id = ? AND remarks LIKE 'Entitlement allocation%' LIMIT 1",
    ).get(alloc.id);
    if (managed) throw conflict('This allocation comes from an entitlement rule. Remove or edit the entitlement rule instead of reversing the grant.');
    const type = getLeaveType(db, alloc.leave_type_id);
    const credited = Number(db.prepare(
      "SELECT COALESCE(SUM(leaves), 0) AS v FROM leave_ledger WHERE source_type = 'leave_allocation' AND source_id = ? AND transaction_type IN ('allocation', 'adjustment')",
    ).get(alloc.id).v);
    const period = periodBalances(db, alloc.employee_id, alloc.leave_type_id).find((p) => p.allocationId === alloc.id);
    const after = (period ? period.balance : credited) - credited;
    if (!type.allow_negative && after < 0) {
      throw conflict(`Cannot reverse: ${type.name_en} has already been used. Cancel those leave applications first.`);
    }
    const now = clock.now();
    db.prepare(
      `INSERT INTO leave_ledger (employee_id, leave_type_id, from_date, to_date, leaves, transaction_type, source_type, source_id, remarks, created_at)
       VALUES (?, ?, ?, ?, ?, 'allocation_reversal', 'leave_allocation', ?, ?, ?)`,
    ).run(alloc.employee_id, alloc.leave_type_id, alloc.from_date, alloc.to_date, -credited, alloc.id, `Reverse allocation #${alloc.id}`, now);
    db.prepare("UPDATE leave_allocations SET status = 'Cancelled' WHERE id = ?").run(alloc.id);
    audit(db, 'leave_allocation', alloc.id, 'reverse', { employee: alloc.employee_id, days: credited });
    return { reversed: alloc.id, days: credited };
  });
}

export function createAllocation(db, clock, { employeeId, leaveTypeId, fromDate, toDate, leaves }) {
  return transaction(db, () => {
    const emp = getEmployee(db, employeeId);
    if (!ACTIVE_EMPLOYEE.includes(emp.status)) throw bad(`${emp.first_name} is ${emp.status}`);
    if (!isDate(fromDate) || !isDate(toDate) || fromDate > toDate) throw bad('Enter a valid period');
    const n = Number(leaves);
    if (!(n > 0)) throw bad('Days must be greater than 0');
    assertNoAllocationOverlap(db, { employeeId: emp.id, leaveTypeId: Number(leaveTypeId), fromDate, toDate });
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
  const emps = db.prepare(`SELECT e.* FROM employees e WHERE ${where.join(' AND ')} ORDER BY e.employee_number`).all(...args);
  const eligible = [];
  const skipped = [];
  const policyTypeIds = mode === 'policy'
    ? db.prepare('SELECT leave_type_id, annual_allocation, annual_allocation_married FROM leave_policy_rows WHERE policy_id = ? AND (annual_allocation > 0 OR annual_allocation_married > 0)').all(Number(f.policyId)).map((r) => Number(r.leave_type_id))
    : [];
  for (const e of emps) {
    const taken = mode === 'policy'
      ? (db.prepare(`SELECT id FROM leave_policy_assignments WHERE employee_id = ? AND status = 'Submitted' AND from_date <= ? AND to_date >= ?`).get(e.id, f.toDate, f.fromDate)
        || policyTypeIds.map((tid) => allocationConflict(db, { employeeId: e.id, leaveTypeId: tid, fromDate: f.fromDate, toDate: f.toDate })).find(Boolean))
      : db.prepare(`SELECT id FROM leave_allocations WHERE employee_id = ? AND leave_type_id = ? AND status = 'Submitted' AND from_date <= ? AND to_date >= ?`).get(e.id, Number(f.leaveTypeId), f.toDate, f.fromDate);
    if (taken) skipped.push({ id: e.id, employee_number: e.employee_number, title: e.title ?? '', name: fullName(e), reason: 'Already has an allocation for this period' });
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
      return { id: e.id, employee_number: e.employee_number, title: e.title ?? '', name: fullName(e), start: plan.start, prorated: plan.prorated, amounts: plan.rows, skippedTypes: plan.skipped };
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
      const eligError = leaveTypeEligibilityError(db, e, type);
      if (eligError) skipped.push({ id: e.id, employee_number: e.employee_number, title: e.title ?? '', name: fullName(e), reason: eligError });
      else rows.push({ id: e.id, employee_number: e.employee_number, title: e.title ?? '', name: fullName(e), amounts: [{ leaveTypeId: type.id, amount: days }] });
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
  // Filters run in SQL (A-17): previously every ledger row was loaded into memory
  // and filtered in JS. Running balances are computed over the filtered stream in
  // ledger order; the screen cap applies unless the caller passes limit: 0 (exports).
  const where = [];
  const args = [];
  const idFilter = (v, label) => {
    if (v === undefined || v === null || v === '') return null;
    const n = Number(v);
    if (!Number.isFinite(n)) throw bad(`Invalid ${label} filter`);
    return n;
  };
  const empId = idFilter(f.employeeId, 'employee');
  if (empId !== null) { where.push('l.employee_id = ?'); args.push(empId); }
  const typeId = idFilter(f.leaveTypeId, 'leave type');
  if (typeId !== null) { where.push('l.leave_type_id = ?'); args.push(typeId); }
  if (f.type) { where.push('l.transaction_type = ?'); args.push(String(f.type)); }
  if (f.from) { where.push('l.to_date >= ?'); args.push(String(f.from)); }
  if (f.to) { where.push('l.from_date <= ?'); args.push(String(f.to)); }
  const all = db.prepare(
    `SELECT l.*, e.employee_number, e.title, e.first_name, e.middle_name, e.last_name, e.family_name, e.full_name_ar,
            replace(replace(trim(e.first_name || ' ' || e.middle_name || ' ' || e.last_name || ' ' || e.family_name), '  ', ' '), '  ', ' ') AS employee_name,
            t.name_en AS type_en, t.name_ar AS type_ar
     FROM leave_ledger l
     JOIN employees e ON e.id = l.employee_id
     JOIN leave_types t ON t.id = l.leave_type_id
     ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
     ORDER BY l.id`,
  ).all(...args);
  const allocsByKey = new Map();
  for (const a of db.prepare('SELECT employee_id, leave_type_id, from_date, to_date FROM leave_allocations ORDER BY from_date, id').all()) {
    const key = `${a.employee_id}|${a.leave_type_id}`;
    if (!allocsByKey.has(key)) allocsByKey.set(key, []);
    allocsByKey.get(key).push(a);
  }
  const running = new Map();
  for (const r of all) {
    const alloc = allocationForDate(allocsByKey.get(`${r.employee_id}|${r.leave_type_id}`) ?? [], r.from_date);
    r.period_from = alloc ? alloc.from_date : r.from_date;
    r.period_to = alloc ? alloc.to_date : r.to_date;
    const key = `${r.employee_id}|${r.leave_type_id}|${r.period_from}|${r.period_to}`;
    running.set(key, roundDays((running.get(key) ?? 0) + r.leaves));
    r.running_balance = running.get(key);
  }
  const cap = f.limit === 0 || f.limit === '0' ? all.length : Math.max(1, Number(f.limit) || 2000);
  return all.reverse().slice(0, cap);
}

export const blockListService = {
  list(db) {
    return db.prepare('SELECT b.*, d.name_en AS department_en FROM leave_block_list b LEFT JOIN departments d ON d.id = b.department_id ORDER BY b.from_date DESC').all();
  },
  create(db, raw) {
    if (!isDate(raw.fromDate) || !isDate(raw.toDate) || raw.fromDate > raw.toDate) throw bad('Enter a valid period');
    let deptId = null;
    if (raw.departmentId !== null && raw.departmentId !== undefined && String(raw.departmentId).trim() !== '') {
      const n = Number(raw.departmentId);
      if (!Number.isInteger(n) || n <= 0) throw bad('Invalid department');
      deptId = n;
    }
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
    `SELECT a.*, e.employee_number, e.title, e.first_name, e.middle_name, e.last_name, e.family_name, e.full_name_ar,
            replace(replace(trim(e.first_name || ' ' || e.middle_name || ' ' || e.last_name || ' ' || e.family_name), '  ', ' '), '  ', ' ') AS employee_name, p.name AS policy_name,
            (SELECT COUNT(*) FROM leave_allocations al WHERE al.policy_assignment_id = a.id AND al.status = 'Submitted') AS allocation_count
     FROM leave_policy_assignments a
     JOIN employees e ON e.id = a.employee_id
     JOIN leave_policies p ON p.id = a.policy_id
     ORDER BY a.id DESC LIMIT 500`,
  ).all();
}
