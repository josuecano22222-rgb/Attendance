import { monthRange, dateRange, weekday, addDays, isDate } from '../core/dates.js';
import { bad } from '../core/errors.js';
import { weekendFor, ACTIVE_EMPLOYEE } from './leave.js';
import { trackingStart } from './common.js';
import { CODES, PRESENT_CODES } from '../core/statuses.js';

/** Employee x day matrix for one month, built from the attendance records and the employee's calendar. */
export function monthlySheet(db, clock, f) {
  if (!/^\d{4}-\d{2}$/.test(f.month ?? '')) throw bad('Choose a month');
  const [from, to] = monthRange(f.month);
  const where = ['e.joining_date <= ?', '(e.relieving_date IS NULL OR e.relieving_date >= ?)'];
  const args = [to, from];
  if (f.status && f.status !== 'all') { where.push('e.status = ?'); args.push(f.status); }
  else if (!f.status) { where.push(`e.status IN ('Active','On Notice')`); }
  for (const [key, col] of [['departmentId', 'department_id'], ['branchId', 'branch_id'], ['designationId', 'designation_id'], ['employeeId', 'id']]) {
    if (f[key]) { where.push(`e.${col} = ?`); args.push(Number(f[key])); }
  }
  const emps = db.prepare(`SELECT e.* FROM employees e WHERE ${where.join(' AND ')} ORDER BY e.employee_number`).all(...args);
  const desigById = new Map(db.prepare('SELECT id, name_en, name_ar FROM designations').all().map((d) => [d.id, d]));
  const recs = db.prepare('SELECT * FROM attendance WHERE att_date BETWEEN ? AND ?').all(from, to);
  const byKey = new Map(recs.map((r) => [`${r.employee_id}|${r.att_date}`, r]));
  const days = dateRange(from, to);
  const today = clock.today();
  const trackStart = trackingStart(db);
  const totals = { ...Object.fromEntries(CODES.map((c) => [c, 0])), WO: 0, unmarked: 0, late: 0, early: 0 };

  const rows = emps.map((e) => {
    const weekly = weekendFor(db);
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
      } else if (trackStart && d < trackStart) code = '';
      else if (weekly.includes(weekday(d))) code = 'WO';
      else code = d > today ? '' : '-';
      if (code === '-') totals.unmarked++;
      else if (code && code !== '' && code in totals) totals[code]++;
      return { date: d, code, attendanceId, leaveId };
    });
    return { id: e.id, employee_number: e.employee_number, name: `${e.first_name} ${e.last_name}`.trim(), designationEn: desigById.get(e.designation_id)?.name_en ?? '', designationAr: desigById.get(e.designation_id)?.name_ar ?? '', cells };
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
    `SELECT COUNT(DISTINCT employee_id) n FROM leave_applications WHERE status = 'Approved' AND from_date <= ? AND to_date >= ?`,
  ).get(today, today).n;
  const onLeaveMonth = db.prepare(
    `SELECT COUNT(DISTINCT employee_id) n FROM leave_applications WHERE status = 'Approved' AND to_date >= ? AND from_date <= ?`,
  ).get(mFrom, mTo).n;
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
