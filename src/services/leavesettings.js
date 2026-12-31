// Per-employee Leave Settings: entitlement rules (annual days per leave type with
// upfront/monthly accrual and a carry-over cap), recurring planned-leave patterns
// (yearly date ranges, yearly nth-weekday, every-N-months series) and compensatory
// credits earned by working on dates the employee was scheduled to be off — inside
// an approved leave, on a planned-leave pattern date, or on a recurring day off.
// Entitlements feed the leave ledger through year allocations (see
// ensureYearAllocations); compensatory credits fund their own leave applications
// without touching ledger balances (see leave.js).
import { transaction, audit, getSetting } from './common.js';
import { bad, conflict, notFound } from '../core/errors.js';
import { isDate, weekday, addDays, daysBetween } from '../core/dates.js';
import { isRecurringDayOff } from './dayoffs.js';

export const ENTITLEMENT_MODES = ['upfront', 'monthly'];
export const PATTERN_KINDS = ['yearly_range', 'nth_yearly', 'every_months'];
export const COMP_SOURCES = ['on_leave', 'on_planned', 'on_dayoff'];
export const COMP_LABELS = {
  on_leave: 'Worked during approved leave',
  on_planned: 'Worked during planned leave',
  on_dayoff: 'Worked on recurring day off',
};

const MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const COMP_WORKING_DAYS = { P: 1, L: 1, TA: 1, TC: 1, HA: 0.5, HP: 0.5 };

const text = (v, max = 200) => (v == null ? '' : String(v).trim().slice(0, max));
const round2 = (n) => Math.round(n * 100) / 100;

function employeeOrThrow(db, employeeId) {
  const emp = db.prepare('SELECT * FROM employees WHERE id = ?').get(Number(employeeId));
  if (!emp) throw notFound('Employee not found');
  return emp;
}

function leaveTypeOrThrow(db, leaveTypeId) {
  const type = db.prepare('SELECT * FROM leave_types WHERE id = ?').get(Number(leaveTypeId));
  if (!type) throw notFound('Leave type not found');
  return type;
}

function validateWindow(raw = {}) {
  const validFrom = raw.validFrom ? String(raw.validFrom) : null;
  const validUntil = raw.validUntil ? String(raw.validUntil) : null;
  if (validFrom && !isDate(validFrom)) throw bad('Effective-from date is not valid');
  if (validUntil && !isDate(validUntil)) throw bad('Effective-until date is not valid');
  if (validFrom && validUntil && validUntil < validFrom) throw bad('Effective-until cannot be before effective-from');
  return { validFrom, validUntil };
}

function withinWindow(date, validFrom, validUntil) {
  if (validFrom && date < validFrom) return false;
  if (validUntil && date > validUntil) return false;
  return true;
}

export function ordinalSuffix(n) {
  const mod100 = Math.abs(n) % 100;
  if (mod100 >= 11 && mod100 <= 13) return 'th';
  return ['th', 'st', 'nd', 'rd'][Math.min(Math.abs(n) % 10, 4)] ?? 'th';
}

export function patternLabel(p) {
  if (!p) return '';
  if (p.kind === 'yearly_range') return `Every year ${MONTHS[p.month - 1]} ${p.start_day} · ${p.duration_days} day(s)`;
  if (p.kind === 'nth_yearly') {
    const ord = p.nth === -1 ? 'last' : `${p.nth}${ordinalSuffix(p.nth)}`;
    return `Every year · ${ord} ${WEEKDAYS[p.weekday]} of ${MONTHS[p.month - 1]} · ${p.duration_days} day(s)`;
  }
  return `Every ${p.interval_months} month(s) from ${p.anchor_date ?? '—'} · ${p.duration_days} day(s)`;
}

export function entitlementLabel(e) {
  const base = `${Number(e.days_per_year)} day(s)/year${e.accrual_mode === 'monthly' ? ' · accrues monthly' : ''}`;
  return Number(e.carryover_days) > 0 ? `${base} · up to ${e.carryover_days} carry-over` : base;
}

// ------------------------------------------------------------ leave year maths

function leaveYearStart(db) {
  const s = getSetting(db, 'leave_year_start') ?? '01-01';
  return /^\d{2}-\d{2}$/.test(s) ? s : '01-01';
}

/** Bounds of the company leave year that starts in `year` (setting leave_year_start, 'MM-DD'). */
export function companyYearBounds(db, year) {
  const start = leaveYearStart(db);
  return { from: `${year}-${start}`, to: addDays(`${year + 1}-${start}`, -1) };
}

export function yearOfDate(db, date) {
  const y = Number(String(date).slice(0, 4));
  return date < `${y}-${leaveYearStart(db)}` ? y - 1 : y;
}

// ------------------------------------------------------------ entitlements

export function normalizeEntitlement(raw = {}) {
  const daysPerYear = Number(raw.daysPerYear);
  if (!Number.isFinite(daysPerYear) || daysPerYear < 0) throw bad('Enter annual days (0 or more)');
  if (daysPerYear > 365) throw bad('Annual days cannot exceed 365');
  const accrualMode = String(raw.accrualMode ?? 'upfront');
  if (!ENTITLEMENT_MODES.includes(accrualMode)) throw bad('Accrual must be upfront or monthly');
  const carryoverDays = raw.carryoverDays === '' || raw.carryoverDays == null ? 0 : Number(raw.carryoverDays);
  if (!Number.isFinite(carryoverDays) || carryoverDays < 0) throw bad('Carry-over cap must be 0 or more');
  const { validFrom, validUntil } = validateWindow(raw);
  return { daysPerYear, accrualMode, carryoverDays, validFrom, validUntil, note: text(raw.note) };
}

export function listEntitlements(db, employeeId) {
  const emp = employeeOrThrow(db, employeeId);
  return db.prepare(
    `SELECT e.*, t.name_en AS leave_type_name_en, t.name_ar AS leave_type_name_ar, t.color AS leave_type_color
     FROM employee_leave_entitlements e JOIN leave_types t ON t.id = e.leave_type_id
     WHERE e.employee_id = ? ORDER BY t.name_en`,
  ).all(emp.id);
}

/** Intersection of the entitlement window with a company year, or null when disjoint. */
function coveredWindow(db, ent, year) {
  const bounds = companyYearBounds(db, year);
  const from = ent.valid_from && ent.valid_from > bounds.from ? ent.valid_from : bounds.from;
  const to = ent.valid_until && ent.valid_until < bounds.to ? ent.valid_until : bounds.to;
  if (to < from) return null;
  return { ...bounds, coveredFrom: from, coveredTo: to };
}

/**
 * Days the entitlement credits for `year`, as known on `referenceDate`.
 * Upfront rules credit their full (window pro-rated) amount immediately; monthly
 * rules credit the elapsed share of the covered window, growing day by day.
 */
export function entitlementYearAmount(db, ent, year, referenceDate) {
  const win = coveredWindow(db, ent, year);
  if (!win) return 0;
  const totalDays = daysBetween(win.from, win.to) + 1;
  const coveredDays = daysBetween(win.coveredFrom, win.coveredTo) + 1;
  const fullCovered = Number(ent.days_per_year) * (coveredDays / totalDays);
  if (ent.accrual_mode !== 'monthly') return round2(fullCovered);
  const elapsedTo = referenceDate < win.coveredFrom ? null : referenceDate > win.coveredTo ? win.coveredTo : referenceDate;
  if (!elapsedTo) return 0;
  const elapsedDays = daysBetween(win.coveredFrom, elapsedTo) + 1;
  return round2(fullCovered * (elapsedDays / coveredDays));
}

/** Per-type credit picture for one leave year — what the profile tab explains to the user. */
export function entitlementBreakdown(db, clock, employeeId, year) {
  const emp = employeeOrThrow(db, employeeId);
  const y = Number(year) || Number(clock.today().slice(0, 4));
  const bounds = companyYearBounds(db, y);
  return listEntitlements(db, emp.id).map((ent) => {
    const win = coveredWindow(db, ent, y);
    return {
      ...ent,
      year: y,
      periodFrom: bounds.from,
      periodTo: bounds.to,
      coveredFrom: win?.coveredFrom ?? null,
      coveredTo: win?.coveredTo ?? null,
      amount: entitlementYearAmount(db, ent, y, clock.today()),
      label: entitlementLabel(ent),
    };
  });
}

/**
 * Syncs year allocations for the employee's entitlement rules with the rules as
 * they read today. Idempotent and safe to run often (profile views, startup, marks):
 * - missing allocations are created (upfront full amount / monthly elapsed share);
 * - entitlement-created allocations are topped up or reduced with an `adjustment`
 *   ledger entry when the accrued amount has grown (monthly mode — A-05) or the
 *   rule was edited (A-06). Manually granted allocations are never auto-adjusted.
 */
export function ensureYearAllocations(db, clock, employeeId, year) {
  const emp = employeeOrThrow(db, employeeId);
  const y = Number(year);
  if (!Number.isInteger(y)) throw bad('Enter a valid year');
  return transaction(db, () => {
    const created = [];
    const adjusted = [];
    const rows = db.prepare('SELECT * FROM employee_leave_entitlements WHERE employee_id = ? ORDER BY leave_type_id').all(emp.id);
    const findAlloc = db.prepare(
      `SELECT * FROM leave_allocations
       WHERE employee_id = ? AND leave_type_id = ? AND status = 'Submitted' AND from_date <= ? AND to_date >= ? LIMIT 1`,
    );
    for (const ent of rows) {
      const win = coveredWindow(db, ent, y);
      if (!win) continue;
      const amount = entitlementYearAmount(db, ent, y, clock.today());
      const existing = findAlloc.get(emp.id, ent.leave_type_id, win.coveredTo, win.coveredFrom);
      const now = clock.now();
      if (!existing) {
        if (!(amount > 0)) continue;
        const r = db.prepare(
          `INSERT INTO leave_allocations (employee_id, leave_type_id, from_date, to_date, new_leaves, policy_assignment_id, status, created_at)
           VALUES (?, ?, ?, ?, ?, NULL, 'Submitted', ?)`,
        ).run(emp.id, ent.leave_type_id, win.coveredFrom, win.coveredTo, amount, now);
        const id = Number(r.lastInsertRowid);
        db.prepare(
          `INSERT INTO leave_ledger (employee_id, leave_type_id, from_date, to_date, leaves, transaction_type, source_type, source_id, remarks, created_at)
           VALUES (?, ?, ?, ?, ?, 'allocation', 'leave_allocation', ?, ?, ?)`,
        ).run(emp.id, ent.leave_type_id, win.coveredFrom, win.coveredTo, amount, id, `Entitlement allocation #${id}`, now);
        audit(db, 'leave_allocation', id, 'create', { employee: emp.id, source: 'entitlement', year: y, days: amount });
        created.push({ id, leaveTypeId: ent.leave_type_id, leaves: amount, fromDate: win.coveredFrom, toDate: win.coveredTo });
        continue;
      }
      // Existing allocation: adjust only when this system created it (its first
      // ledger entry carries the Entitlement remark). Manual grants stay untouched.
      const managed = db.prepare(
        "SELECT 1 FROM leave_ledger WHERE source_type = 'leave_allocation' AND source_id = ? AND remarks LIKE 'Entitlement allocation%' LIMIT 1",
      ).get(existing.id);
      if (!managed) continue;
      const credited = Number(db.prepare(
        "SELECT COALESCE(SUM(leaves), 0) AS v FROM leave_ledger WHERE source_type = 'leave_allocation' AND source_id = ? AND transaction_type IN ('allocation', 'adjustment')",
      ).get(existing.id).v);
      const diff = round2(amount - credited);
      if (!diff) continue;
      db.prepare(
        `INSERT INTO leave_ledger (employee_id, leave_type_id, from_date, to_date, leaves, transaction_type, source_type, source_id, remarks, created_at)
         VALUES (?, ?, ?, ?, ?, 'adjustment', 'leave_allocation', ?, ?, ?)`,
      ).run(emp.id, ent.leave_type_id, win.coveredFrom, win.coveredTo, diff, existing.id, `Entitlement adjustment for ${y}`, now);
      if (amount > 0) {
        db.prepare('UPDATE leave_allocations SET new_leaves = ? WHERE id = ?').run(amount, existing.id);
      }
      audit(db, 'leave_allocation', existing.id, 'adjust', { employee: emp.id, source: 'entitlement', year: y, days: diff, credited: round2(amount) });
      adjusted.push({ id: existing.id, leaveTypeId: ent.leave_type_id, adjustment: diff, credited: round2(amount) });
    }
    return { created, adjusted };
  });
}

/**
 * Year-end rollover for one company year (A-07): for every entitlement rule with a
 * carry-over cap, the unused balance of that year's allocation expires except up to
 * the cap, which is posted as a carry_forward into the next year's allocation.
 * Idempotent — a second run posts nothing. Rules without a cap are left alone:
 * their unused days simply lapse because balances are bound to their own period.
 */
export function applyYearEndCarryOver(db, clock, year) {
  const y = Number(year);
  if (!Number.isInteger(y)) throw bad('Enter a valid year');
  return transaction(db, () => {
    const results = [];
    const findAlloc = db.prepare(
      `SELECT * FROM leave_allocations
       WHERE employee_id = ? AND leave_type_id = ? AND status = 'Submitted' AND from_date <= ? AND to_date >= ? LIMIT 1`,
    );
    const ents = db.prepare('SELECT * FROM employee_leave_entitlements ORDER BY employee_id, leave_type_id').all();
    for (const ent of ents) {
      const win = coveredWindow(db, ent, y);
      if (!win) continue;
      const capEnt = Number(ent.carryover_days) || 0;
      if (!(capEnt > 0)) continue;
      const type = db.prepare('SELECT * FROM leave_types WHERE id = ?').get(ent.leave_type_id);
      if (!type) continue;
      let cap = capEnt;
      if (Number(type.carry_forward_max) > 0) cap = Math.min(cap, Number(type.carry_forward_max));
      const alloc = findAlloc.get(ent.employee_id, ent.leave_type_id, win.coveredTo, win.coveredFrom);
      if (!alloc) continue;
      const already = db.prepare("SELECT 1 FROM leave_ledger WHERE source_type = 'year_end_carryover' AND source_id = ? LIMIT 1").get(alloc.id);
      if (already) {
        results.push({ employeeId: ent.employee_id, leaveTypeId: ent.leave_type_id, year: y, carried: 0, expired: 0, alreadyApplied: true });
        continue;
      }
      const nextWin = coveredWindow(db, ent, y + 1);
      if (!nextWin) continue;
      ensureYearAllocations(db, clock, ent.employee_id, y + 1);
      const nextAlloc = findAlloc.get(ent.employee_id, ent.leave_type_id, nextWin.coveredTo, nextWin.coveredFrom);
      if (!nextAlloc) continue;
      const balance = Number(db.prepare(
        `SELECT COALESCE(SUM(leaves), 0) AS v FROM leave_ledger
         WHERE employee_id = ? AND leave_type_id = ? AND from_date >= ? AND to_date <= ?`,
      ).get(ent.employee_id, ent.leave_type_id, alloc.from_date, alloc.to_date).v);
      const unused = Math.max(0, round2(balance));
      const carried = Math.min(unused, cap);
      const expiredAmt = round2(unused - carried); // forfeited remainder (reported)
      const now = clock.now();
      // The whole unused balance leaves the source period; the carried part is
      // then re-posted into the next year below, so neither period double-counts.
      if (unused > 0) {
        db.prepare(
          `INSERT INTO leave_ledger (employee_id, leave_type_id, from_date, to_date, leaves, transaction_type, source_type, source_id, remarks, created_at)
           VALUES (?, ?, ?, ?, ?, 'expiry', 'year_end_carryover', ?, ?, ?)`,
        ).run(ent.employee_id, ent.leave_type_id, alloc.from_date, alloc.to_date, -unused, alloc.id, `Year-end expiry ${y}`, now);
      }
      if (carried > 0) {
        db.prepare(
          `INSERT INTO leave_ledger (employee_id, leave_type_id, from_date, to_date, leaves, transaction_type, source_type, source_id, remarks, created_at)
           VALUES (?, ?, ?, ?, ?, 'carry_forward', 'year_end_carryover', ?, ?, ?)`,
        ).run(ent.employee_id, ent.leave_type_id, nextAlloc.from_date, nextAlloc.to_date, carried, alloc.id, `Carried forward from ${y}`, now);
      }
      if (expiredAmt > 0 || carried > 0) {
        audit(db, 'leave_allocation', alloc.id, 'year_end', { employee: ent.employee_id, year: y, carried, expired: expiredAmt, cap });
      }
      results.push({ employeeId: ent.employee_id, leaveTypeId: ent.leave_type_id, year: y, carried, expired: expiredAmt });
    }
    return results;
  });
}

/** Startup/periodic sync for everyone: current-year accrual top-ups plus the
 *  previous year's carry-over rollover. Cheap when nothing changed. */
export function syncAllEntitlements(db, clock) {
  const year = yearOfDate(db, clock.today());
  const ids = db.prepare('SELECT DISTINCT employee_id FROM employee_leave_entitlements').all().map((r) => r.employee_id);
  let created = 0;
  let adjusted = 0;
  for (const id of ids) {
    const r = ensureYearAllocations(db, clock, id, year);
    created += r.created.length;
    adjusted += r.adjusted.length;
  }
  const carryOver = applyYearEndCarryOver(db, clock, year - 1);
  return { employees: ids.length, created, adjusted, carryOver };
}

/** Creates or updates the employee's entitlement rule for one leave type, then syncs allocations. */
export function upsertEntitlement(db, clock, employeeId, leaveTypeId, raw) {
  const emp = employeeOrThrow(db, employeeId);
  const type = leaveTypeOrThrow(db, leaveTypeId);
  const v = normalizeEntitlement(raw);
  const row = transaction(db, () => {
    const now = clock.now();
    const cur = db.prepare('SELECT id FROM employee_leave_entitlements WHERE employee_id = ? AND leave_type_id = ?').get(emp.id, type.id);
    let id;
    if (cur) {
      id = cur.id;
      db.prepare(
        `UPDATE employee_leave_entitlements
         SET days_per_year = ?, accrual_mode = ?, carryover_days = ?, valid_from = ?, valid_until = ?, note = ?, updated_at = ?
         WHERE id = ?`,
      ).run(v.daysPerYear, v.accrualMode, v.carryoverDays, v.validFrom, v.validUntil, v.note, now, id);
      audit(db, 'employee_leave_entitlement', id, 'update', { employeeId: emp.id, leaveTypeId: type.id, daysPerYear: v.daysPerYear });
    } else {
      const r = db.prepare(
        `INSERT INTO employee_leave_entitlements (employee_id, leave_type_id, days_per_year, accrual_mode, carryover_days, valid_from, valid_until, note, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(emp.id, type.id, v.daysPerYear, v.accrualMode, v.carryoverDays, v.validFrom, v.validUntil, v.note, now, now);
      id = Number(r.lastInsertRowid);
      audit(db, 'employee_leave_entitlement', id, 'create', { employeeId: emp.id, leaveTypeId: type.id, daysPerYear: v.daysPerYear });
    }
    return db.prepare('SELECT * FROM employee_leave_entitlements WHERE id = ?').get(id);
  });
  // Keep balances real: credit the current leave year now and next year's upfront grant.
  // Editing an existing rule posts the difference as an adjustment (A-06); the
  // adjustments are returned so the UI can tell the user the balance moved.
  const year = yearOfDate(db, clock.today());
  const sync = transaction(db, () => ({
    current: ensureYearAllocations(db, clock, emp.id, year),
    next: ensureYearAllocations(db, clock, emp.id, year + 1),
  }));
  return { ...row, adjustments: [...sync.current.adjusted, ...sync.next.adjusted] };
}

export function removeEntitlement(db, clock, employeeId, entitlementId) {
  const emp = employeeOrThrow(db, employeeId);
  return transaction(db, () => {
    const cur = db.prepare('SELECT * FROM employee_leave_entitlements WHERE id = ? AND employee_id = ?').get(Number(entitlementId), emp.id);
    if (!cur) throw notFound('Entitlement rule not found');
    db.prepare('DELETE FROM employee_leave_entitlements WHERE id = ?').run(cur.id);
    audit(db, 'employee_leave_entitlement', cur.id, 'delete', { employeeId: emp.id, leaveTypeId: cur.leave_type_id });
    return { ok: true };
  });
}

// ------------------------------------------------------- planned-leave patterns

export function normalizePattern(raw = {}) {
  const kind = String(raw.kind ?? '');
  if (!PATTERN_KINDS.includes(kind)) throw bad('Choose a pattern: yearly dates, nth weekday of a month, or every N months');
  const durationDays = Number(raw.durationDays ?? 1);
  if (!Number.isInteger(durationDays) || durationDays < 1 || durationDays > 30) throw bad('Pattern length must be 1–30 days');
  const { validFrom, validUntil } = validateWindow(raw);
  const out = {
    kind, month: null, startDay: null, nth: null, weekday: null,
    durationDays, intervalMonths: null, anchorDate: null, validFrom, validUntil, note: text(raw.note),
  };
  if (kind === 'yearly_range') {
    const month = Number(raw.month);
    const startDay = Number(raw.startDay);
    if (!Number.isInteger(month) || month < 1 || month > 12) throw bad('Choose a month');
    if (!Number.isInteger(startDay) || startDay < 1 || startDay > 31) throw bad('Choose a start day (1–31)');
    out.month = month;
    out.startDay = startDay;
  } else if (kind === 'nth_yearly') {
    const month = Number(raw.month);
    const nth = Number(raw.nth);
    const wd = Number(raw.weekday);
    if (!Number.isInteger(month) || month < 1 || month > 12) throw bad('Choose a month');
    if (![1, 2, 3, 4, 5, -1].includes(nth)) throw bad('Choose the 1st, 2nd, 3rd, 4th, 5th or last occurrence');
    if (!Number.isInteger(wd) || wd < 0 || wd > 6) throw bad('Choose a weekday');
    out.month = month;
    out.nth = nth;
    out.weekday = wd;
  } else {
    const every = Number(raw.intervalMonths);
    if (!Number.isInteger(every) || every < 1 || every > 12) throw bad('Interval must be 1–12 months');
    const anchorDate = raw.anchorDate ? String(raw.anchorDate) : null;
    if (!isDate(anchorDate)) throw bad('Choose the first occurrence date');
    out.intervalMonths = every;
    out.anchorDate = anchorDate;
  }
  return out;
}

const daysInMonth = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate();
const monthIndex = (y, m) => y * 12 + (m - 1);

/** Pure: every date in [fromDate, toDate] a pattern row covers, sorted and de-duplicated. */
export function patternOccurrences(p, fromDate, toDate) {
  if (!p || !isDate(fromDate) || !isDate(toDate) || fromDate > toDate) return [];
  const found = new Set();
  const pushRange = (start) => {
    for (let i = 0; i < Number(p.duration_days || 1); i++) {
      const d = addDays(start, i);
      if (d >= fromDate && d <= toDate && withinWindow(d, p.valid_from, p.valid_until)) found.add(d);
    }
  };
  const y0 = Number(fromDate.slice(0, 4));
  const y1 = Number(toDate.slice(0, 4));
  if (p.kind === 'yearly_range') {
    for (let y = y0 - 1; y <= y1 + 1; y++) {
      const day = Math.min(Number(p.start_day), daysInMonth(y, p.month));
      pushRange(`${y}-${String(p.month).padStart(2, '0')}-${String(day).padStart(2, '0')}`);
    }
  } else if (p.kind === 'nth_yearly') {
    for (let y = y0 - 1; y <= y1 + 1; y++) {
      const dim = daysInMonth(y, p.month);
      const mm = String(p.month).padStart(2, '0');
      let day;
      if (p.nth === -1) {
        const lastDow = weekday(`${y}-${mm}-${String(dim).padStart(2, '0')}`);
        day = dim - ((lastDow - p.weekday + 7) % 7);
      } else {
        const firstDow = weekday(`${y}-${mm}-01`);
        day = 1 + ((p.weekday - firstDow + 7) % 7) + (Number(p.nth) - 1) * 7;
        if (day > dim) continue;
      }
      pushRange(`${y}-${mm}-${String(day).padStart(2, '0')}`);
    }
  } else if (p.kind === 'every_months') {
    if (!p.anchor_date || !isDate(p.anchor_date) || !p.interval_months) return [];
    const anchorIdx = monthIndex(Number(p.anchor_date.slice(0, 4)), Number(p.anchor_date.slice(5, 7)));
    const anchorDay = Number(p.anchor_date.slice(8, 10));
    const fromIdx = monthIndex(y0, Number(fromDate.slice(5, 7)));
    const toIdx = monthIndex(y1, Number(toDate.slice(5, 7)));
    for (let idx = fromIdx - 1; idx <= toIdx + 1; idx++) {
      if (idx < anchorIdx || (idx - anchorIdx) % Number(p.interval_months) !== 0) continue;
      const y = Math.floor(idx / 12);
      const m = (idx % 12) + 1;
      const day = Math.min(anchorDay, daysInMonth(y, m));
      pushRange(`${y}-${String(m).padStart(2, '0')}-${String(day).padStart(2, '0')}`);
    }
  }
  return [...found].sort();
}

export function listPatterns(db, employeeId) {
  const emp = employeeOrThrow(db, employeeId);
  return db.prepare(
    `SELECT p.*, t.name_en AS leave_type_name_en, t.name_ar AS leave_type_name_ar, t.color AS leave_type_color
     FROM employee_leave_patterns p JOIN leave_types t ON t.id = p.leave_type_id
     WHERE p.employee_id = ? ORDER BY t.name_en, p.kind, p.month, p.id`,
  ).all(emp.id);
}

/** Map date -> pattern row for every planned-leave date in the range (first pattern wins). */
export function patternDateMap(db, employeeId, fromDate, toDate) {
  const map = new Map();
  for (const p of listPatterns(db, employeeId)) {
    for (const d of patternOccurrences(p, fromDate, toDate)) {
      if (!map.has(d)) map.set(d, p);
    }
  }
  return map;
}

export const leavePatternService = {
  create(db, clock, employeeId, raw) {
    const emp = employeeOrThrow(db, employeeId);
    const type = leaveTypeOrThrow(db, raw?.leaveTypeId);
    const v = normalizePattern(raw);
    return transaction(db, () => {
      const now = clock.now();
      const r = db.prepare(
        `INSERT INTO employee_leave_patterns (employee_id, leave_type_id, kind, month, start_day, nth, weekday, duration_days, interval_months, anchor_date, valid_from, valid_until, note, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(emp.id, type.id, v.kind, v.month, v.startDay, v.nth, v.weekday, v.durationDays, v.intervalMonths, v.anchorDate, v.validFrom, v.validUntil, v.note, now, now);
      const row = db.prepare('SELECT * FROM employee_leave_patterns WHERE id = ?').get(Number(r.lastInsertRowid));
      audit(db, 'employee_leave_pattern', row.id, 'create', { employeeId: emp.id, leaveTypeId: type.id, kind: v.kind });
      return row;
    });
  },

  update(db, clock, employeeId, patternId, raw) {
    const emp = employeeOrThrow(db, employeeId);
    const type = leaveTypeOrThrow(db, raw?.leaveTypeId);
    const v = normalizePattern(raw);
    return transaction(db, () => {
      const cur = db.prepare('SELECT * FROM employee_leave_patterns WHERE id = ? AND employee_id = ?').get(Number(patternId), emp.id);
      if (!cur) throw notFound('Planned-leave pattern not found');
      db.prepare(
        `UPDATE employee_leave_patterns
         SET leave_type_id = ?, kind = ?, month = ?, start_day = ?, nth = ?, weekday = ?, duration_days = ?, interval_months = ?, anchor_date = ?, valid_from = ?, valid_until = ?, note = ?, updated_at = ?
         WHERE id = ?`,
      ).run(type.id, v.kind, v.month, v.startDay, v.nth, v.weekday, v.durationDays, v.intervalMonths, v.anchorDate, v.validFrom, v.validUntil, v.note, clock.now(), cur.id);
      audit(db, 'employee_leave_pattern', cur.id, 'update', { employeeId: emp.id, leaveTypeId: type.id, kind: v.kind });
      return db.prepare('SELECT * FROM employee_leave_patterns WHERE id = ?').get(cur.id);
    });
  },

  remove(db, clock, employeeId, patternId) {
    const emp = employeeOrThrow(db, employeeId);
    return transaction(db, () => {
      const cur = db.prepare('SELECT * FROM employee_leave_patterns WHERE id = ? AND employee_id = ?').get(Number(patternId), emp.id);
      if (!cur) throw notFound('Planned-leave pattern not found');
      db.prepare('DELETE FROM employee_leave_patterns WHERE id = ?').run(cur.id);
      audit(db, 'employee_leave_pattern', cur.id, 'delete', { employeeId: emp.id });
      return { ok: true };
    });
  },
};

/** Planned dates in [from, to] with their pattern, plus any that already hold an attendance record. */
export function previewPlannedLeave(db, employeeId, from, to) {
  employeeOrThrow(db, employeeId);
  if (!isDate(from) || !isDate(to)) throw bad('Choose valid preview dates');
  if (to < from) throw bad('Preview end date cannot be before the start date');
  if (daysBetween(from, to) > 732) throw bad('Preview range is too large (maximum about two years)');
  const byDate = new Map();
  for (const p of listPatterns(db, employeeId)) {
    for (const d of patternOccurrences(p, from, to)) {
      if (!byDate.has(d)) byDate.set(d, p);
    }
  }
  const recorded = new Set(
    db.prepare('SELECT att_date FROM attendance WHERE employee_id = ? AND att_date BETWEEN ? AND ?').all(Number(employeeId), from, to).map((r) => r.att_date),
  );
  const dates = [...byDate.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([date, p]) => ({
    date,
    patternId: p.id,
    leaveTypeId: p.leave_type_id,
    kind: p.kind,
    leaveTypeNameEn: p.leave_type_name_en,
    leaveTypeNameAr: p.leave_type_name_ar,
    color: p.leave_type_color,
  }));
  return { from, to, dates, conflicts: dates.map((d) => d.date).filter((d) => recorded.has(d)) };
}

// ------------------------------------------------------ compensatory credits

export function compCreditDays(status) {
  return COMP_WORKING_DAYS[status] ?? 0;
}

export function compLabel(source) {
  return COMP_LABELS[source] ?? source;
}

function approvedLeaveApps(db, employeeId, from, to) {
  return db.prepare(
    `SELECT id, leave_type_id, from_date, to_date, half_day, half_day_date FROM leave_applications
     WHERE employee_id = ? AND status = 'Approved' AND from_date <= ? AND to_date >= ? ORDER BY from_date`,
  ).all(employeeId, to, from);
}

function leaveAppCovering(apps, date) {
  for (const app of apps) {
    if (date < app.from_date || date > app.to_date) continue;
    if (app.half_day) {
      if (app.half_day_date === date) return app;
      continue;
    }
    return app;
  }
  return null;
}

/**
 * Finds attendance recorded as worked (P/TA/TC full day, HA/HP half) on dates the
 * employee was scheduled off — approved leave first, then planned-leave patterns,
 * then recurring day offs — and banks a compensatory credit for each new one.
 * Idempotent per (employee, date); safe to run on every profile view.
 */
export function scanCompCredits(db, clock, employeeId, opts = {}) {
  const emp = employeeOrThrow(db, employeeId);
  const today = clock.today();
  const from = opts.fromDate && isDate(opts.fromDate) ? opts.fromDate : addDays(today, -370);
  const to = opts.toDate && isDate(opts.toDate) ? opts.toDate : today;
  if (from > to) return { created: [], alreadyKnown: 0 };
  return transaction(db, () => {
    const apps = approvedLeaveApps(db, emp.id, from, to);
    const planned = patternDateMap(db, emp.id, from, to);
    const rows = db.prepare(
      'SELECT id, att_date, status FROM attendance WHERE employee_id = ? AND att_date BETWEEN ? AND ? ORDER BY att_date',
    ).all(emp.id, from, to);
    const now = clock.now();
    const created = [];
    let alreadyKnown = 0;
    for (const row of rows) {
      const days = compCreditDays(row.status);
      if (!(days > 0)) continue;
      const date = row.att_date;
      let source = null;
      let app = null;
      const cover = leaveAppCovering(apps, date);
      if (cover) {
        source = 'on_leave';
        app = cover;
      } else if (planned.has(date)) {
        source = 'on_planned';
      } else if (isRecurringDayOff(db, emp.id, date)) {
        source = 'on_dayoff';
      }
      if (!source) continue;
      const existing = db.prepare('SELECT id FROM employee_comp_credits WHERE employee_id = ? AND earned_date = ?').get(emp.id, date);
      if (existing) {
        db.prepare('UPDATE employee_comp_credits SET source_attendance_id = ? WHERE id = ? AND source_attendance_id IS NULL').run(row.id, existing.id);
        alreadyKnown++;
        continue;
      }
      const note = `${compLabel(source)} (${row.status})`;
      const r = db.prepare(
        `INSERT INTO employee_comp_credits (employee_id, earned_date, days, source, leave_type_id, application_id, note, created_at, source_attendance_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(emp.id, date, days, source, app?.leave_type_id ?? planned.get(date)?.leave_type_id ?? null, app?.id ?? null, note, now, row.id);
      const id = Number(r.lastInsertRowid);
      audit(db, 'employee_comp_credit', id, 'create', { employeeId: emp.id, earnedDate: date, days, source });
      created.push({ id, date, days, source, leaveTypeId: app?.leave_type_id ?? planned.get(date)?.leave_type_id ?? null });
    }
    return { created, alreadyKnown };
  });
}

export function listCompCredits(db, employeeId) {
  const emp = employeeOrThrow(db, employeeId);
  return db.prepare(
    `SELECT c.*, t.name_en AS leave_type_name_en, t.name_ar AS leave_type_name_ar, t.color AS leave_type_color
     FROM employee_comp_credits c LEFT JOIN leave_types t ON t.id = c.leave_type_id
     WHERE c.employee_id = ? ORDER BY c.earned_date DESC, c.id DESC`,
  ).all(emp.id).map((r) => ({ ...r, remaining_days: round2(Number(r.days) - Number(r.used_days ?? 0)) }));
}

/**
 * Days of this credit still spendable: earned minus already consumed minus what
 * open applications have reserved at submit time (A-14 reservation rule).
 * `excludeApplicationId` frees the caller's own reservation (used at approval).
 */
export function compCreditRemaining(db, credit, excludeApplicationId = 0) {
  if (!credit) return 0;
  const reserved = Number(db.prepare(
    "SELECT COALESCE(SUM(total_days), 0) AS v FROM leave_applications WHERE comp_credit_id = ? AND status = 'Open' AND id <> ?",
  ).get(credit.id, Number(excludeApplicationId) || 0).v);
  return round2(Number(credit.days) - Number(credit.used_days ?? 0) - reserved);
}

export function removeCompCredit(db, clock, employeeId, creditId) {
  const emp = employeeOrThrow(db, employeeId);
  return transaction(db, () => {
    const row = db.prepare('SELECT * FROM employee_comp_credits WHERE id = ? AND employee_id = ?').get(Number(creditId), emp.id);
    if (!row) throw notFound('Compensatory credit not found');
    if (Number(row.used_days ?? 0) > 0 || row.used_application_id) throw conflict(`This credit already funded leave #${row.used_application_id} and cannot be deleted`);
    if (db.prepare("SELECT 1 FROM leave_applications WHERE comp_credit_id = ? AND status = 'Open' LIMIT 1").get(row.id)) {
      throw conflict('This credit is reserved by an open leave application and cannot be deleted');
    }
    db.prepare('DELETE FROM employee_comp_credits WHERE id = ?').run(row.id);
    audit(db, 'employee_comp_credit', row.id, 'delete', { employeeId: emp.id, earnedDate: row.earned_date });
    return { ok: true };
  });
}

// --------------------------------------------------------------- suggestions

/**
 * Looks for recurring rhythms in the employee's approved leave history: the same
 * calendar date taken in 2+ different years (suggest a yearly pattern), or leave
 * starts repeating at a steady month gap (suggest an every-N-months pattern).
 */
export function detectPlannedSuggestions(db, employeeId, clock) {
  const emp = employeeOrThrow(db, employeeId);
  const apps = db.prepare(
    `SELECT * FROM leave_applications WHERE employee_id = ? AND status = 'Approved' ORDER BY from_date, id`,
  ).all(emp.id);
  if (apps.length < 3) return [];
  const existing = listPatterns(db, emp.id);
  const mostCommonType = (group) => {
    const tally = new Map();
    for (const a of group) tally.set(a.leave_type_id, (tally.get(a.leave_type_id) ?? 0) + 1);
    return [...tally.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
  };
  const suggestions = [];

  const byMonthDay = new Map();
  for (const a of apps) {
    const md = String(a.from_date).slice(5);
    if (!byMonthDay.has(md)) byMonthDay.set(md, { years: new Set(), apps: [] });
    const g = byMonthDay.get(md);
    g.years.add(String(a.from_date).slice(0, 4));
    g.apps.push(a);
  }
  for (const [md, g] of [...byMonthDay.entries()].sort((a, b) => b[1].apps.length - a[1].apps.length)) {
    if (g.years.size < 2) continue;
    const month = Number(md.slice(0, 2));
    const startDay = Number(md.slice(3, 5));
    if (existing.some((p) => p.kind === 'yearly_range' && p.month === month && Math.min(p.start_day, daysInMonth(2027, month)) === startDay)) continue;
    const durationDays = Math.max(...g.apps.map((a) => daysBetween(a.from_date, a.to_date) + 1));
    suggestions.push({
      kind: 'yearly_range', month, startDay, nth: null, weekday: null, intervalMonths: null, anchorDate: null,
      durationDays, leaveTypeId: mostCommonType(g.apps), years: g.years.size, count: g.apps.length,
      evidence: `${g.apps.length} approved leave(s) starting ${MONTHS[month - 1]} ${startDay} across ${g.years.size} years`,
      confidence: 'high',
    });
  }

  if (apps.length >= 3) {
    const tally = new Map();
    for (let i = 1; i < apps.length; i++) {
      const gap = Math.round(daysBetween(apps[i - 1].from_date, apps[i].from_date) / 30.4375);
      if (gap >= 1 && gap <= 12) tally.set(gap, (tally.get(gap) ?? 0) + 1);
    }
    let best = null;
    for (const [gap, count] of tally.entries()) {
      if (count >= 2 && (!best || count > best.count)) best = { gap, count };
    }
    if (best && !existing.some((p) => p.kind === 'every_months' && p.interval_months === best.gap)) {
      const durationDays = Math.max(...apps.map((a) => daysBetween(a.from_date, a.to_date) + 1));
      suggestions.push({
        kind: 'every_months', month: null, startDay: null, nth: null, weekday: null,
        intervalMonths: best.gap, anchorDate: apps[0].from_date,
        durationDays, leaveTypeId: mostCommonType(apps), count: best.count,
        evidence: `Leave starts repeat about every ${best.gap} month(s) (${best.count} times)`,
        confidence: 'medium',
      });
    }
  }

  suggestions.sort((a, b) => (a.confidence === b.confidence ? 0 : a.confidence === 'high' ? -1 : 1));
  return suggestions.slice(0, 3);
}

// ------------------------------------------------------------ profile bundle

/** Everything the profile Leave Settings tab needs in one call. */
export function employeeLeaveSettings(db, clock, employeeId) {
  const emp = employeeOrThrow(db, employeeId);
  scanCompCredits(db, clock, emp.id);
  const today = clock.today();
  const year = yearOfDate(db, today);
  ensureYearAllocations(db, clock, emp.id, year);
  const preview = previewPlannedLeave(db, emp.id, addDays(today, -56), addDays(today, 365));
  return {
    employeeId: emp.id,
    year,
    today,
    entitlements: listEntitlements(db, emp.id),
    breakdown: entitlementBreakdown(db, clock, emp.id, year),
    patterns: listPatterns(db, emp.id),
    credits: listCompCredits(db, emp.id),
    types: db.prepare('SELECT id, name_en, name_ar, color FROM leave_types WHERE is_active = 1 ORDER BY name_en').all(),
    previewDates: preview.dates,
    previewConflicts: preview.conflicts,
    suggestions: detectPlannedSuggestions(db, emp.id, clock),
  };
}
