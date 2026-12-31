// Recurring per-employee day-off rules: weekly patterns (every Friday), every-N-weeks
// series (alternate Saturdays) and monthly nth-weekday patterns (last Monday monthly),
// each with an effective window. Plus attendance-history pattern detection that
// recognises recurring days the employee already seems to take off and suggests them
// as rules. These rules plug into nonWorkingReason, so marking, daily tracking,
// day counts, leave counting and the monthly sheet all honour them automatically.
import { transaction, audit, getSetting } from './common.js';
import { bad, notFound } from '../core/errors.js';
import { isDate, weekday, addDays, dateRange, daysBetween } from '../core/dates.js';
import { PRESENT_CODES } from '../core/statuses.js';

export const DAY_OFF_KINDS = ['weekly', 'interval', 'nth'];
const text = (v, max = 120) => (v == null ? '' : String(v).trim().slice(0, max));

function employeeOrThrow(db, employeeId) {
  const emp = db.prepare('SELECT * FROM employees WHERE id = ?').get(Number(employeeId));
  if (!emp) throw notFound('Employee not found');
  return emp;
}

export function normalizeRule(raw = {}) {
  const kind = String(raw.kind ?? 'weekly');
  if (!DAY_OFF_KINDS.includes(kind)) throw bad('Choose a day-off pattern: every week, every N weeks, or monthly');
  const wd = Number(raw.weekday);
  if (!Number.isInteger(wd) || wd < 0 || wd > 6) throw bad('Choose a weekday');
  let intervalWeeks = 1;
  let anchorDate = null;
  if (kind === 'interval') {
    intervalWeeks = Number(raw.intervalWeeks ?? 2);
    if (!Number.isInteger(intervalWeeks) || intervalWeeks < 2 || intervalWeeks > 12) {
      throw bad('Interval must be between 2 and 12 weeks');
    }
    anchorDate = raw.anchorDate ? String(raw.anchorDate) : null;
    if (!isDate(anchorDate)) throw bad('Choose the series start date');
    if (weekday(anchorDate) !== wd) throw bad('The series start date must fall on the chosen weekday');
  }
  let nth = null;
  if (kind === 'nth') {
    nth = Number(raw.nth);
    if (![1, 2, 3, 4, -1].includes(nth)) throw bad('Choose the 1st, 2nd, 3rd, 4th or last occurrence');
  }
  const validFrom = raw.validFrom ? String(raw.validFrom) : null;
  const validUntil = raw.validUntil ? String(raw.validUntil) : null;
  if (validFrom && !isDate(validFrom)) throw bad('Effective-from date is not valid');
  if (validUntil && !isDate(validUntil)) throw bad('Effective-until date is not valid');
  if (validFrom && validUntil && validUntil < validFrom) throw bad('Effective-until cannot be before effective-from');
  return { kind, weekday: wd, intervalWeeks, anchorDate, nth, validFrom, validUntil, note: text(raw.note) };
}

/** Pure predicate: does this rule (a DB row) make dateStr a day off? */
export function ruleMatches(rule, dateStr) {
  if (!rule || !isDate(dateStr)) return false;
  if (rule.valid_from && dateStr < rule.valid_from) return false;
  if (rule.valid_until && dateStr > rule.valid_until) return false;
  const wd = weekday(dateStr);
  if (rule.kind === 'weekly') return wd === rule.weekday;
  if (rule.kind === 'interval') {
    if (wd !== rule.weekday || !rule.anchor_date || dateStr < rule.anchor_date) return false;
    return (daysBetween(rule.anchor_date, dateStr) / 7) % rule.interval_weeks === 0;
  }
  if (rule.kind === 'nth') {
    if (wd !== rule.weekday) return false;
    if (rule.nth === -1) return addDays(dateStr, 7).slice(0, 7) !== dateStr.slice(0, 7);
    return Math.ceil(Number(dateStr.slice(8, 10)) / 7) === rule.nth;
  }
  return false;
}

export function matchingRule(rules, dateStr) {
  return (rules ?? []).find((r) => ruleMatches(r, dateStr)) ?? null;
}

export function listRules(db, employeeId) {
  employeeOrThrow(db, employeeId);
  return db.prepare('SELECT * FROM employee_recurring_offs WHERE employee_id = ? ORDER BY weekday, kind, id').all(Number(employeeId));
}

/** Map employeeId -> rule rows, for bulk callers (daily status, monthly sheet). */
export function rulesByEmployee(db, employeeIds) {
  const map = new Map();
  const ids = [...new Set((employeeIds ?? []).map(Number).filter((n) => Number.isInteger(n) && n > 0))];
  if (!ids.length) return map;
  const marks = ids.map(() => '?').join(',');
  for (const r of db.prepare(`SELECT * FROM employee_recurring_offs WHERE employee_id IN (${marks})`).all(...ids)) {
    if (!map.has(r.employee_id)) map.set(r.employee_id, []);
    map.get(r.employee_id).push(r);
  }
  return map;
}

/** The matching rule for (employee, date), or null. Accepts an employee row or an ID. */
export function isRecurringDayOff(db, empOrId, dateStr) {
  const id = empOrId && typeof empOrId === 'object' ? empOrId.id : Number(empOrId);
  if (!id) return null;
  const rules = db.prepare('SELECT * FROM employee_recurring_offs WHERE employee_id = ?').all(id);
  return matchingRule(rules, dateStr);
}

export const dayOffService = {
  create(db, employeeId, raw) {
    const emp = employeeOrThrow(db, employeeId);
    const v = normalizeRule(raw);
    return transaction(db, () => {
      const now = new Date().toISOString();
      const r = db.prepare(
        `INSERT INTO employee_recurring_offs (employee_id, kind, weekday, interval_weeks, anchor_date, nth, valid_from, valid_until, note, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(emp.id, v.kind, v.weekday, v.intervalWeeks, v.anchorDate, v.nth, v.validFrom, v.validUntil, v.note, now, now);
      const row = db.prepare('SELECT * FROM employee_recurring_offs WHERE id = ?').get(Number(r.lastInsertRowid));
      audit(db, 'employee_day_off', row.id, 'create', { employeeId: emp.id, kind: v.kind, weekday: v.weekday });
      return row;
    });
  },

  update(db, employeeId, ruleId, raw) {
    const emp = employeeOrThrow(db, employeeId);
    const v = normalizeRule(raw);
    return transaction(db, () => {
      const cur = db.prepare('SELECT * FROM employee_recurring_offs WHERE id = ? AND employee_id = ?').get(Number(ruleId), emp.id);
      if (!cur) throw notFound('Day-off rule not found');
      db.prepare(
        `UPDATE employee_recurring_offs SET kind=?, weekday=?, interval_weeks=?, anchor_date=?, nth=?, valid_from=?, valid_until=?, note=?, updated_at=? WHERE id=?`,
      ).run(v.kind, v.weekday, v.intervalWeeks, v.anchorDate, v.nth, v.validFrom, v.validUntil, v.note, new Date().toISOString(), cur.id);
      audit(db, 'employee_day_off', cur.id, 'update', { employeeId: emp.id, kind: v.kind, weekday: v.weekday });
      return db.prepare('SELECT * FROM employee_recurring_offs WHERE id = ?').get(cur.id);
    });
  },

  remove(db, employeeId, ruleId) {
    const emp = employeeOrThrow(db, employeeId);
    return transaction(db, () => {
      const cur = db.prepare('SELECT * FROM employee_recurring_offs WHERE id = ? AND employee_id = ?').get(Number(ruleId), emp.id);
      if (!cur) throw notFound('Day-off rule not found');
      db.prepare('DELETE FROM employee_recurring_offs WHERE id = ?').run(cur.id);
      audit(db, 'employee_day_off', cur.id, 'delete', { employeeId: emp.id });
      return { ok: true };
    });
  },
};

/** Dates in [from, to] covered by the employee's rules, plus any that already hold an attendance record. */
export function previewRange(db, employeeId, from, to) {
  employeeOrThrow(db, employeeId);
  if (!isDate(from) || !isDate(to)) throw bad('Choose valid preview dates');
  if (to < from) throw bad('Preview end date cannot be before the start date');
  if (daysBetween(from, to) > 732) throw bad('Preview range is too large (maximum about two years)');
  const rules = db.prepare('SELECT * FROM employee_recurring_offs WHERE employee_id = ?').all(Number(employeeId));
  const dates = dateRange(from, to).filter((d) => matchingRule(rules, d));
  const recorded = new Set(
    db.prepare('SELECT att_date FROM attendance WHERE employee_id = ? AND att_date BETWEEN ? AND ?').all(Number(employeeId), from, to).map((r) => r.att_date),
  );
  return { from, to, dates, conflicts: dates.filter((d) => recorded.has(d)) };
}

// ---------- pattern detection over recent attendance history ----------

/**
 * Scans the last 12 weeks: a weekday the employee was never marked present on and
 * mostly left unmarked looks like an informal recurring day off. Also detects
 * every-other-week rhythms. Returns up to 3 suggestions, strongest first.
 */
export function detectPatterns(db, employeeId, clock) {
  const emp = employeeOrThrow(db, employeeId);
  const today = clock.today();
  const end = addDays(today, -1);
  const windowStart = addDays(today, -84);
  const start = emp.joining_date > windowStart ? emp.joining_date : windowStart;
  if (start > end) return [];
  const weekend = JSON.parse(getSetting(db, 'weekly_off') ?? '[0,6]');
  const rules = db.prepare('SELECT * FROM employee_recurring_offs WHERE employee_id = ?').all(emp.id);
  const att = new Map(
    db.prepare('SELECT att_date, status FROM attendance WHERE employee_id = ? AND att_date BETWEEN ? AND ?').all(emp.id, start, end).map((r) => [r.att_date, r.status]),
  );
  const allDays = dateRange(start, end);
  // Guard against thin data: only suggest patterns for employees with a real
  // attendance footprint in the window (otherwise every new hire looks "patterned").
  const workable = allDays.filter((d) => !weekend.includes(weekday(d)) && !matchingRule(rules, d));
  const presentTotal = workable.filter((d) => PRESENT_CODES.includes(att.get(d))).length;
  if (!workable.length || presentTotal < 10 || presentTotal / workable.length < 0.3) return [];
  const suggestions = [];

  for (let wd = 0; wd <= 6; wd++) {
    if (weekend.includes(wd)) continue;
    const occ = allDays.filter((d) => weekday(d) === wd && !matchingRule(rules, d));
    if (occ.length < 6) continue;
    const unmarked = occ.filter((d) => !att.has(d));
    const present = occ.filter((d) => PRESENT_CODES.includes(att.get(d)));
    if (present.length === 0 && unmarked.length / occ.length >= 0.75) {
      suggestions.push({
        kind: 'weekly', weekday: wd, intervalWeeks: 1, anchorDate: null, nth: null,
        occurrences: occ.length, unmarked: unmarked.length,
        confidence: Math.round((100 * unmarked.length) / occ.length),
        lastDate: occ[occ.length - 1],
      });
      continue;
    }
    for (const phase of [0, 1]) {
      const sub = occ.filter((_, i) => i % 2 === phase);
      const other = occ.filter((_, i) => i % 2 !== phase);
      if (sub.length < 4 || !other.length) continue;
      const subUnmarked = sub.filter((d) => !att.has(d));
      const subPresent = sub.filter((d) => PRESENT_CODES.includes(att.get(d)));
      const otherPresent = other.filter((d) => PRESENT_CODES.includes(att.get(d)));
      if (subPresent.length === 0 && subUnmarked.length / sub.length >= 0.8 && otherPresent.length / other.length >= 0.5) {
        suggestions.push({
          kind: 'interval', weekday: wd, intervalWeeks: 2, anchorDate: sub[0], nth: null,
          occurrences: sub.length, unmarked: subUnmarked.length,
          confidence: Math.round((100 * subUnmarked.length) / sub.length),
          lastDate: sub[sub.length - 1],
        });
        break;
      }
    }
  }
  suggestions.sort((a, b) => b.confidence - a.confidence || b.unmarked - a.unmarked);
  return suggestions.slice(0, 3);
}

/** Everything the profile Day-offs tab needs in one call. */
export function employeeDayOffs(db, clock, employeeId) {
  return {
    employeeId: Number(employeeId),
    rules: listRules(db, employeeId),
    suggestions: detectPatterns(db, employeeId, clock),
  };
}
