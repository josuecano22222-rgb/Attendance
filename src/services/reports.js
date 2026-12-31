import { monthRange, dateRange, weekday, addDays, isDate } from '../core/dates.js';
import { bad } from '../core/errors.js';
import { weekendFor, ACTIVE_EMPLOYEE } from './leave.js';
import { matchingRule, rulesByEmployee } from './dayoffs.js';
import { trackingStart } from './common.js';
import { listPatterns, patternOccurrences } from './leavesettings.js';
import { CODES, PRESENT_CODES } from '../core/statuses.js';
import { fullName } from './people.js';

/** Employee x day matrix for one month, built from the attendance records and the employee's calendar. */
export function monthlySheet(db, clock, f) {
  if (!/^\d{4}-\d{2}$/.test(f.month ?? '')) throw bad('Choose a month');
  const [from, to] = monthRange(f.month);
  const where = ['e.joining_date <= ?', '(e.relieving_date IS NULL OR e.relieving_date >= ?)'];
  const args = [to, from];
  if (f.status && f.status !== 'all') { where.push('e.status = ?'); args.push(f.status); }
  else if (!f.status && !f.employeeId) {
    // Default register membership (A-02): everyone employed at some point in the
    // month — current Active/On Notice staff, anyone with a relieving date that
    // overlaps the month (leavers stay on the register for months they worked),
    // or anyone with attendance recorded in the month. Inactive staff with no
    // relieving date and no records are excluded; pick them via the status filter.
    where.push(`(e.status IN ('Active','On Notice') OR e.relieving_date IS NOT NULL OR EXISTS (SELECT 1 FROM attendance a WHERE a.employee_id = e.id AND a.att_date BETWEEN ? AND ?))`);
    args.push(from, to);
  }
  for (const [key, col] of [['departmentId', 'department_id'], ['employeeId', 'id']]) {
    if (f[key]) { where.push(`e.${col} = ?`); args.push(Number(f[key])); }
  }
  const emps = db.prepare(`SELECT e.* FROM employees e WHERE ${where.join(' AND ')} ORDER BY e.employee_number`).all(...args);
  const recs = db.prepare('SELECT * FROM attendance WHERE att_date BETWEEN ? AND ?').all(from, to);
  const byKey = new Map(recs.map((r) => [`${r.employee_id}|${r.att_date}`, r]));
  const days = dateRange(from, to);
  const today = clock.today();
  const trackStart = trackingStart(db);
  const rulesMap = rulesByEmployee(db, emps.map((e) => e.id));
  const totals = { ...Object.fromEntries(CODES.map((c) => [c, 0])), WO: 0, unmarked: 0, late: 0, early: 0 };

  const weekly = weekendFor(db);
  const rows = emps.map((e) => {
    const cells = days.map((d) => {
      const rec = byKey.get(`${e.id}|${d}`);
      let code;
      let attendanceId = null;
      let leaveId = null;
      if (rec) {
        code = rec.status;
        attendanceId = rec.id;
        leaveId = rec.leave_application_id;
        if (rec.late_entry) totals.late++;
        if (rec.early_exit) totals.early++;
      } else if (d < e.joining_date || (e.relieving_date && d > e.relieving_date)) code = ''; // outside employment: blank, never unmarked (A-03)
      else if (trackStart && d < trackStart) code = '';
      else if (weekly.includes(weekday(d)) || matchingRule(rulesMap.get(e.id) ?? [], d)) code = 'WO';
      else code = d > today ? '' : '-';
      if (code === '-') totals.unmarked++;
      else if (code && code !== '' && code in totals) totals[code]++;
      return { date: d, code, attendanceId, leaveId };
    });
    return { id: e.id, employee_number: e.employee_number, title: e.title ?? '', firstName: e.first_name, middleName: e.middle_name, lastName: e.last_name, familyName: e.family_name, name: fullName(e), cells };
  });
  return { month: f.month, from, to, days: days.map((d) => ({ date: d, weekday: weekday(d) })), rows, totals };
}

/** Dashboard number cards, a 14-day trend, and leave by type for the current month. */
export function dashboard(db, clock) {
  const today = clock.today();
  const [mFrom, mTo] = monthRange(today.slice(0, 7));
  const activeCount = db.prepare(
    `SELECT COUNT(*) n FROM employees WHERE status IN ('Active','On Notice') AND joining_date <= ? AND (relieving_date IS NULL OR relieving_date >= ?)`,
  ).get(today, today).n;
  const countCodes = (codes, d = today) => codes.reduce((s, c) => s + db.prepare('SELECT COUNT(*) n FROM attendance WHERE att_date = ? AND status = ?').get(d, c).n, 0);
  const presentToday = countCodes(PRESENT_CODES);
  // LV attendance rows are already marked records, so unmarked is simply
  // active employees with no attendance row at all today.
  const markedEmployees = db.prepare('SELECT COUNT(DISTINCT employee_id) n FROM attendance WHERE att_date = ?').get(today).n;
  const onLeaveToday = db.prepare(
    `SELECT COUNT(DISTINCT employee_id) n FROM (
       SELECT employee_id FROM leave_applications WHERE status = 'Approved' AND from_date <= ? AND to_date >= ?
       UNION SELECT employee_id FROM attendance WHERE att_date = ? AND status IN ('LV','HP'))`,
  ).get(today, today, today).n;
  const onLeaveMonth = db.prepare(
    `SELECT COUNT(DISTINCT employee_id) n FROM (
       SELECT employee_id FROM leave_applications WHERE status = 'Approved' AND to_date >= ? AND from_date <= ?
       UNION SELECT employee_id FROM attendance WHERE att_date BETWEEN ? AND ? AND status IN ('LV','HP'))`,
  ).get(mFrom, mTo, mFrom, mTo).n;
  const pendingLeave = db.prepare(`SELECT COUNT(*) n FROM leave_applications WHERE status = 'Open'`).get().n;
  const trend = [];
  for (let i = 13; i >= 0; i--) {
    const d = addDays(today, -i);
    const rows = db.prepare('SELECT status, COUNT(*) n FROM attendance WHERE att_date = ? GROUP BY status').all(d);
    trend.push({ date: d, ...Object.fromEntries(rows.map((r) => [r.status, r.n])) });
  }
  const byType = db.prepare(
    `SELECT t.id, t.name_en, t.name_ar, t.color, COUNT(*) AS n FROM attendance a JOIN leave_types t ON t.id = a.leave_type_id
     WHERE a.att_date BETWEEN ? AND ? AND a.status IN ('LV','HP') GROUP BY t.id ORDER BY n DESC`,
  ).all(mFrom, mTo);
  const lateToday = db.prepare("SELECT COUNT(*) n FROM attendance WHERE att_date = ? AND (status = 'L' OR late_entry = 1)").get(today).n;
  const earlyToday = db.prepare('SELECT COUNT(*) n FROM attendance WHERE att_date = ? AND early_exit = 1').get(today).n;
  return {
    today,
    cards: {
      presentToday,
      absentToday: countCodes(['A']),
      halfDayToday: countCodes(['HA', 'HP']),
      onLeaveToday,
      onLeaveThisMonth: onLeaveMonth,
      unmarkedToday: trackingStart(db) && today < trackingStart(db) ? 0 : Math.max(0, activeCount - markedEmployees),
      pendingLeaveRequests: pendingLeave,
      lateToday,
      earlyToday,
    },
    trend,
    byType,
  };
}

const INSIGHT_CATEGORIES = {
  present: ['P', 'L', 'TA', 'TC'],
  absent: ['A'],
  half: ['HA', 'HP'],
  leave: ['LV'],
  other: ['FP', 'S'],
};

/**
 * Rich aggregates for the dashboard infographics: a 14-day attendance series,
 * the 30-day status mix, department attendance rates, leave granted/used/pending
 * per type, a 12-week absence-rate trend, top absentees, and compensatory /
 * planned-leave counters. All windows are relative to clock.today().
 */
export function insights(db, clock) {
  const today = clock.today();
  const weekend = weekendFor(db);
  const activeOn = (d) => db.prepare(
    `SELECT COUNT(*) n FROM employees WHERE status IN ('Active','On Notice') AND joining_date <= ? AND (relieving_date IS NULL OR relieving_date >= ?)`,
  ).get(d, d).n;
  const sumCodes = (codes, n) => codes.reduce((s, c) => s + (n[c] ?? 0), 0);
  const rangeCount = (codes, from, to) => codes.reduce(
    (s, c) => s + db.prepare('SELECT COUNT(*) n FROM attendance WHERE att_date BETWEEN ? AND ? AND status = ?').get(from, to, c).n, 0,
  );

  const days14 = [];
  for (let i = 13; i >= 0; i--) {
    const d = addDays(today, -i);
    const rows = db.prepare('SELECT status, COUNT(*) n FROM attendance WHERE att_date = ? GROUP BY status').all(d);
    const by = Object.fromEntries(rows.map((r) => [r.status, r.n]));
    days14.push({
      date: d,
      weekend: weekend.includes(weekday(d)),
      expected: activeOn(d),
      present: sumCodes(INSIGHT_CATEGORIES.present, by),
      absent: by.A ?? 0,
      half: sumCodes(INSIGHT_CATEGORIES.half, by),
      leave: by.LV ?? 0,
      other: sumCodes(INSIGHT_CATEGORIES.other, by),
    });
  }

  const from30 = addDays(today, -29);
  const byCode30 = Object.fromEntries(db.prepare(
    'SELECT status, COUNT(*) n FROM attendance WHERE att_date BETWEEN ? AND ? GROUP BY status',
  ).all(from30, today).map((r) => [r.status, r.n]));
  const mix30 = Object.fromEntries(
    Object.entries(INSIGHT_CATEGORIES).map(([k, codes]) => [k, rangeCount(codes, from30, today)]),
  );

  const deptRates = db.prepare(
    `SELECT d.id, d.name_en, d.name_ar,
       (SELECT COUNT(*) FROM employees e WHERE e.department_id = d.id AND e.status IN ('Active','On Notice')) AS employees,
       COALESCE(SUM(CASE WHEN a.status IN ('P','L','TA','TC') THEN 1 ELSE 0 END), 0) AS present,
       COALESCE(SUM(CASE WHEN a.status = 'A' THEN 1 ELSE 0 END), 0) AS absent
     FROM departments d
     LEFT JOIN employees e ON e.department_id = d.id AND e.status IN ('Active','On Notice')
     LEFT JOIN attendance a ON a.employee_id = e.id AND a.att_date BETWEEN ? AND ?
     GROUP BY d.id ORDER BY employees DESC, d.name_en`,
  ).all(from30, today).map((r) => ({
    ...r,
    rate: r.present + r.absent ? Math.round((r.present / (r.present + r.absent)) * 1000) / 10 : null,
  }));

  const pendingByType = new Map(db.prepare(
    `SELECT leave_type_id, COALESCE(SUM(total_days), 0) n FROM leave_applications WHERE status = 'Open' GROUP BY leave_type_id`,
  ).all().map((r) => [r.leave_type_id, r.n]));
  const leaveTypes = db.prepare(
    `SELECT t.id, t.name_en, t.name_ar, t.color,
       COALESCE(SUM(CASE WHEN l.transaction_type IN ('allocation','carry_forward','allocation_reversal') THEN l.leaves END), 0) AS granted,
       COALESCE(-SUM(CASE WHEN l.transaction_type IN ('application','application_reversal') THEN l.leaves END), 0) AS used
     FROM leave_types t LEFT JOIN leave_ledger l ON l.leave_type_id = t.id
     WHERE t.is_active = 1 GROUP BY t.id ORDER BY t.name_en`,
  ).all().map((t) => ({
    ...t,
    granted: Math.round(t.granted * 100) / 100,
    used: Math.round(t.used * 100) / 100,
    pending: pendingByType.get(t.id) ?? 0,
  }));

  const trend12w = [];
  for (let k = 11; k >= 0; k--) {
    const end = addDays(today, -7 * k);
    const start = addDays(end, -6);
    let expected = 0;
    for (let i = 0; i < 7; i++) {
      const d = addDays(start, i);
      if (!weekend.includes(weekday(d))) expected += activeOn(d);
    }
    const absent = rangeCount(['A'], start, end);
    trend12w.push({ start, absent, expected, rate: expected ? Math.round((absent / expected) * 1000) / 10 : 0 });
  }

  const topAbsence = db.prepare(
    `SELECT e.*, COUNT(*) n FROM attendance a JOIN employees e ON e.id = a.employee_id
     WHERE a.status = 'A' AND a.att_date BETWEEN ? AND ? GROUP BY e.id ORDER BY n DESC, e.employee_number LIMIT 5`,
  ).all(from30, today).map((e) => ({ id: e.id, title: e.title ?? '', name: fullName(e), employeeNumber: e.employee_number, days: e.n }));

  const soonTo = addDays(today, 6);
  let plannedNext7 = 0;
  for (const e of db.prepare("SELECT id FROM employees WHERE status IN ('Active','On Notice')").all()) {
    for (const p of listPatterns(db, e.id)) plannedNext7 += patternOccurrences(p, today, soonTo).length;
  }

  return {
    today,
    kpis: {
      activeEmployees: activeOn(today),
      presentToday: rangeCount(INSIGHT_CATEGORIES.present, today, today),
      absentToday: rangeCount(['A'], today, today),
      halfToday: rangeCount(INSIGHT_CATEGORIES.half, today, today),
      onLeaveToday: db.prepare(
        `SELECT COUNT(DISTINCT employee_id) n FROM (
           SELECT employee_id FROM leave_applications WHERE status = 'Approved' AND from_date <= ? AND to_date >= ?
           UNION SELECT employee_id FROM attendance WHERE att_date = ? AND status IN ('LV','HP'))`,
      ).get(today, today, today).n,
      pendingLeave: db.prepare(`SELECT COUNT(*) n FROM leave_applications WHERE status = 'Open'`).get().n,
      compCreditsAvailable: db.prepare('SELECT COUNT(*) n FROM employee_comp_credits WHERE used_days < days').get().n,
      compCreditsEarned30: db.prepare('SELECT COUNT(*) n FROM employee_comp_credits WHERE earned_date >= ?').get(from30).n,
      plannedNext7,
    },
    days14,
    mix30,
    byCode30,
    deptRates,
    leaveTypes,
    trend12w,
    topAbsence,
  };
}

/** CSV with a UTF-8 BOM so Arabic opens correctly in Excel. */
export function toCsv(columns, rows) {
  const esc = (v) => {
    let s = v == null ? '' : String(v);
    if (typeof v === 'string' && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines = [columns.map((c) => esc(c.label)).join(',')];
  for (const r of rows) lines.push(columns.map((c) => esc(typeof c.value === 'function' ? c.value(r) : r[c.value])).join(','));
  return '\uFEFF' + lines.join('\r\n') + '\r\n';
}

export { ACTIVE_EMPLOYEE, isDate };
