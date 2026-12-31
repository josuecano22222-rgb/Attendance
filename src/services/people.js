import { transaction, audit, getSetting, setSetting } from './common.js';
import { isDate } from '../core/dates.js';
import { normalizeSearch } from '../core/text.js';
import { bad, conflict, notFound } from '../core/errors.js';

export const EMPLOYEE_STATUSES = ['Active', 'Inactive', 'Suspended', 'On Notice', 'Left'];
export const MARITAL_STATUSES = ['', 'Single', 'Married'];
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const text = (v, max = 200) => (v == null ? '' : String(v).trim().slice(0, max));
const refId = (v) => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  if (!Number.isInteger(n) || n <= 0) throw bad('Invalid reference');
  return n;
};

function exists(db, table, id, label) {
  if (id == null) return;
  if (!db.prepare(`SELECT 1 FROM ${table} WHERE id = ?`).get(id)) throw bad(`${label} not found`);
}

export function fullName(e) {
  return [e.first_name, e.middle_name, e.last_name, e.family_name]
    .map((p) => String(p ?? '').trim())
    .filter(Boolean)
    .join(' ');
}

/** Primary employee identifier everywhere: the Title (epithet/byname, اللقب) first,
 *  then the secondary full name (first/middle/last/family). */
export function employeeLabel(e) {
  if (!e) return '';
  const title = String(e.title ?? '').trim();
  const name = String(e.full_name ?? fullName(e) ?? '').trim();
  return title && name && name !== title ? `${title} \u00b7 ${name}` : (name || title);
}

export function validateEmployee(db, raw, selfId = null) {
  const v = {
    employeeNumber: text(raw.employeeNumber, 40),
    title: text(raw.title, 20),
    firstName: text(raw.firstName, 80),
    middleName: text(raw.middleName, 80),
    lastName: text(raw.lastName, 80),
    familyName: text(raw.familyName, 80),
    fullNameAr: text(raw.fullNameAr, 200),
    maritalStatus: raw.maritalStatus == null ? '' : text(raw.maritalStatus, 20),
    status: raw.status ?? 'Active',
    departmentId: refId(raw.departmentId),
    reportsToId: refId(raw.reportsToId),
    leaveApproverId: refId(raw.leaveApproverId),
    joiningDate: raw.joiningDate,
    relievingDate: raw.relievingDate ? raw.relievingDate : null,
    deviceId: text(raw.deviceId, 60),
    phone: text(raw.phone, 40),
    email: text(raw.email, 120),
  };
  if (!v.firstName) throw bad('First name is required');
  if (!MARITAL_STATUSES.includes(v.maritalStatus)) throw bad('Marital status must be Single or Married (or leave it blank)');
  if (!EMPLOYEE_STATUSES.includes(v.status)) throw bad('Invalid status');
  if (!isDate(v.joiningDate)) throw bad('Joining date is required (YYYY-MM-DD)');
  if (v.relievingDate && !isDate(v.relievingDate)) throw bad('Relieving date must be YYYY-MM-DD');
  if (v.relievingDate && v.relievingDate < v.joiningDate) throw bad('Relieving date cannot be before joining date');
  if (v.email && !EMAIL.test(v.email)) throw bad('Email address is not valid');
  if (selfId && v.reportsToId === selfId) throw bad('An employee cannot report to themselves');
  if (selfId && v.leaveApproverId === selfId) throw bad('An employee cannot be their own leave approver');
  exists(db, 'departments', v.departmentId, 'Department');
  exists(db, 'employees', v.reportsToId, 'Manager');
  exists(db, 'employees', v.leaveApproverId, 'Leave approver');
  return v;
}

function searchKey(v, number) {
  return normalizeSearch([number, v.title, v.firstName, v.middleName, v.lastName, v.familyName, v.fullNameAr, v.maritalStatus, v.email, v.phone, v.deviceId].join(' '));
}

/** Maps a stored employee row back to the camelCase input shape used by validate/update. */
export function employeeToRaw(e) {
  return {
    employeeNumber: e.employee_number, title: e.title, firstName: e.first_name, middleName: e.middle_name,
    lastName: e.last_name, familyName: e.family_name, fullNameAr: e.full_name_ar,
    maritalStatus: e.marital_status ?? '', status: e.status,
    departmentId: e.department_id,
    reportsToId: e.reports_to_id, leaveApproverId: e.leave_approver_id,
    joiningDate: e.joining_date, relievingDate: e.relieving_date, deviceId: e.device_id,
    phone: e.phone, email: e.email,
  };
}

const LIST_SQL = `
  SELECT e.id, e.employee_number, e.title, e.first_name, e.middle_name, e.last_name, e.family_name,
         COALESCE(NULLIF(e.full_name_ar, ''), replace(replace(trim(e.first_name || ' ' || e.middle_name || ' ' || e.last_name || ' ' || e.family_name), '  ', ' '), '  ', ' ')) AS full_name_ar,
         e.marital_status, e.status, e.joining_date, e.relieving_date, e.email, e.phone, e.device_id, e.created_at,
         e.department_id, e.reports_to_id, e.leave_approver_id,
         d.name_en AS department_en, d.name_ar AS department_ar,
         replace(replace(trim(e.first_name || ' ' || e.middle_name || ' ' || e.last_name || ' ' || e.family_name), '  ', ' '), '  ', ' ') AS full_name
  FROM employees e
  LEFT JOIN departments d ON d.id = e.department_id`;

export const peopleService = {
  list(db, f = {}) {
    const where = [];
    const args = [];
    if (f.q) {
      where.push('e.search_key LIKE ?');
      args.push(`%${normalizeSearch(f.q)}%`);
    }
    if (f.status && f.status !== 'all') {
      where.push('e.status = ?');
      args.push(f.status);
    }
    for (const [key, col] of [['departmentId', 'department_id'], ['reportsToId', 'reports_to_id']]) {
      if (f[key]) {
        where.push(`e.${col} = ?`);
        args.push(Number(f[key]));
      }
    }
    if (f.maritalStatus) {
      where.push('e.marital_status = ?');
      args.push(f.maritalStatus);
    }
    if (f.joiningFrom) {
      where.push('e.joining_date >= ?');
      args.push(f.joiningFrom);
    }
    if (f.joiningTo) {
      where.push('e.joining_date <= ?');
      args.push(f.joiningTo);
    }
    const limit = (f.limit === 0 || f.limit === '0') ? -1 : Math.min(Number(f.limit) || 500, 5000);
    const offset = Number(f.offset) || 0;
    const sql = `${LIST_SQL} ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY e.employee_number LIMIT ? OFFSET ?`;
    const rows = db.prepare(sql).all(...args, limit, offset);
    const total = db.prepare(`SELECT COUNT(*) n FROM employees e ${where.length ? 'WHERE ' + where.join(' AND ') : ''}`).get(...args).n;
    return { rows, total };
  },

  get(db, id) {
    const row = db.prepare(`${LIST_SQL} WHERE e.id = ?`).get(Number(id));
    if (!row) throw notFound('Employee not found');
    return row;
  },

  create(db, raw) {
    return transaction(db, () => {
      const v = validateEmployee(db, raw);
      let number = v.employeeNumber;
      if (number) {
        if (db.prepare('SELECT 1 FROM employees WHERE employee_number = ?').get(number)) throw conflict(`Employee ID ${number} already exists`);
      } else {
        const prefix = getSetting(db, 'employee_series_prefix') ?? 'EMP-';
        let next = Number(getSetting(db, 'employee_series_next') ?? '1');
        if (!Number.isInteger(next) || next < 1) next = 1;
        // Skip numbers already taken (e.g. created manually ahead of the counter);
        // previously the collision rolled the counter back and jammed forever (A-11).
        const taken = db.prepare('SELECT 1 FROM employees WHERE employee_number = ?');
        while (taken.get(`${prefix}${String(next).padStart(4, '0')}`)) next++;
        number = `${prefix}${String(next).padStart(4, '0')}`;
        setSetting(db, 'employee_series_next', next + 1);
      }
      const now = new Date().toISOString();
      const r = db
        .prepare(
          `INSERT INTO employees (employee_number, title, first_name, middle_name, last_name, family_name, full_name_ar, marital_status, status,
             department_id, reports_to_id, leave_approver_id,
             joining_date, relieving_date, device_id, phone, email, search_key, created_at, updated_at)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        )
        .run(number, v.title, v.firstName, v.middleName, v.lastName, v.familyName, v.fullNameAr, v.maritalStatus, v.status,
          v.departmentId, v.reportsToId, v.leaveApproverId,
          v.joiningDate, v.relievingDate, v.deviceId, v.phone, v.email, searchKey(v, number), now, now);
      const id = Number(r.lastInsertRowid);
      audit(db, 'employee', id, 'create', { employeeNumber: number });
      return this.get(db, id);
    });
  },

  update(db, id, raw) {
    return transaction(db, () => {
      const cur = db.prepare('SELECT * FROM employees WHERE id = ?').get(Number(id));
      if (!cur) throw notFound('Employee not found');
      if (raw?.employeeNumber != null && String(raw.employeeNumber).trim() !== '' && String(raw.employeeNumber).trim() !== cur.employee_number) {
        throw bad('Employee ID cannot be changed');
      }
      const v = validateEmployee(db, { fullNameAr: cur.full_name_ar, ...raw, employeeNumber: cur.employee_number }, cur.id);
      const cycle = (mgr) => {
        let c = mgr;
        for (let i = 0; c && i < 1000; i++) {
          if (c === cur.id) return true;
          c = db.prepare('SELECT reports_to_id FROM employees WHERE id = ?').get(c)?.reports_to_id ?? null;
        }
        return false;
      };
      if (v.reportsToId && cycle(v.reportsToId)) throw bad('This manager already reports (directly or indirectly) to this employee');
      db.prepare(
        `UPDATE employees SET title=?, first_name=?, middle_name=?, last_name=?, family_name=?, full_name_ar=?, marital_status=?, status=?,
           department_id=?, reports_to_id=?, leave_approver_id=?,
           joining_date=?, relieving_date=?, device_id=?, phone=?, email=?, search_key=?, updated_at=?
         WHERE id = ?`,
      ).run(v.title, v.firstName, v.middleName, v.lastName, v.familyName, v.fullNameAr, v.maritalStatus, v.status,
        v.departmentId, v.reportsToId, v.leaveApproverId,
        v.joiningDate, v.relievingDate, v.deviceId, v.phone, v.email, searchKey(v, cur.employee_number),
        new Date().toISOString(), cur.id);
      const FIELD_MAP = { title: 'title', firstName: 'first_name', middleName: 'middle_name', lastName: 'last_name', familyName: 'family_name', fullNameAr: 'full_name_ar', maritalStatus: 'marital_status', status: 'status', departmentId: 'department_id', reportsToId: 'reports_to_id', leaveApproverId: 'leave_approver_id', joiningDate: 'joining_date', relievingDate: 'relieving_date', deviceId: 'device_id', phone: 'phone', email: 'email' };
      const changed = Object.entries(FIELD_MAP).filter(([k, col]) => String(v[k] ?? '') !== String(cur[col] ?? '')).map(([k]) => k);
      if (changed.length) audit(db, 'employee', cur.id, 'update', { changed });
      return this.get(db, cur.id);
    });
  },

  /**
   * Bulk update: changes only the chosen field(s) on each selected employee.
   * Allowed fields: status, maritalStatus, departmentId. Each employee is saved in its
   * own transaction, so one failure neither blocks nor rolls back the others.
   * Returns { updated: [ids], failed: [{ id, message }] }.
   */
  bulkUpdate(db, ids, set) {
    const ALLOWED = ['status', 'maritalStatus', 'departmentId'];
    const patch = {};
    for (const k of ALLOWED) if (set && set[k] !== undefined) patch[k] = set[k];
    if (!Object.keys(patch).length) throw bad('Choose at least one field to update');
    const unique = [...new Set((ids ?? []).map(Number).filter((n) => Number.isFinite(n)))];
    if (!unique.length) throw bad('Select at least one employee');
    const updated = [];
    const failed = [];
    for (const id of unique) {
      try {
        const cur = db.prepare('SELECT * FROM employees WHERE id = ?').get(id);
        if (!cur) { failed.push({ id, message: 'Employee not found' }); continue; }
        this.update(db, id, { ...employeeToRaw(cur), employeeNumber: cur.employee_number, ...patch });
        updated.push(id);
      } catch (e) {
        failed.push({ id, message: e.message });
      }
    }
    return { updated, failed };
  },

  /** Deletes an employee only if no records depend on them; otherwise recommends Inactive. */
  remove(db, id) {
    return transaction(db, () => {
      const emp = db.prepare('SELECT id, first_name FROM employees WHERE id = ?').get(Number(id));
      if (!emp) throw notFound('Employee not found');
      const usage = [
        ['attendance', 'attendance records'],
        ['leave_applications', 'leave applications'],
        ['leave_ledger', 'leave ledger entries'],
        ['leave_allocations', 'leave allocations'],
        ['leave_policy_assignments', 'leave policy assignments'],
      ];
      for (const [table, label] of usage) {
        if (db.prepare(`SELECT 1 FROM ${table} WHERE employee_id = ? LIMIT 1`).get(emp.id)) {
          throw conflict(`${emp.first_name} has ${label}, so the record cannot be deleted. Set the status to Inactive instead.`);
        }
      }
      db.prepare('DELETE FROM employees WHERE id = ?').run(emp.id);
      audit(db, 'employee', emp.id, 'delete');
      return { ok: true };
    });
  },

  /** Profile: attendance and leave summary for one employee. */
  profile(db, id) {
    const emp = this.get(db, id);
    const att = db.prepare(
      `SELECT att_date, status, remaining_half_status, late_entry, early_exit, source, notes
       FROM attendance WHERE employee_id = ? ORDER BY att_date DESC LIMIT 60`,
    ).all(emp.id);
    const activity = db.prepare(
      `SELECT action, detail, at FROM audit_log WHERE entity = 'employee' AND entity_id = ? ORDER BY id DESC LIMIT 100`,
    ).all(String(emp.id));
    return { employee: emp, attendance: att, activity };
  },

  // ---- Departments ----
  listDepartments(db) {
    return db.prepare(
      `SELECT d.id, d.name_en, d.name_ar, d.parent_id, d.head_employee_id, d.is_group,
              p.name_en AS parent_en,
              CASE WHEN trim(COALESCE(h.title, '')) <> '' THEN trim(h.title) || ' \u00b7 ' || replace(replace(trim(h.first_name || ' ' || h.middle_name || ' ' || h.last_name || ' ' || h.family_name), '  ', ' '), '  ', ' ')
                   ELSE replace(replace(trim(h.first_name || ' ' || h.middle_name || ' ' || h.last_name || ' ' || h.family_name), '  ', ' '), '  ', ' ') END AS head_name,
              (SELECT COUNT(*) FROM employees e WHERE e.department_id = d.id) AS employee_count
       FROM departments d
       LEFT JOIN departments p ON p.id = d.parent_id
       LEFT JOIN employees h ON h.id = d.head_employee_id
       ORDER BY d.name_en`,
    ).all();
  },

  createDepartment(db, raw) {
    return transaction(db, () => {
      const nameEn = text(raw.nameEn ?? raw.name, 120);
      if (!nameEn) throw bad('Department name is required');
      if (db.prepare('SELECT 1 FROM departments WHERE name_en = ?').get(nameEn)) throw conflict(`Department "${nameEn}" already exists`);
      const parentId = refId(raw.parentId);
      exists(db, 'departments', parentId, 'Parent department');
      const headId = refId(raw.headEmployeeId);
      exists(db, 'employees', headId, 'Department head');
      const r = db.prepare('INSERT INTO departments (name_en, name_ar, parent_id, head_employee_id, is_group) VALUES (?,?,?,?,?)').run(
        nameEn, text(raw.nameAr, 120), parentId, headId, raw.isGroup ? 1 : 0,
      );
      audit(db, 'department', r.lastInsertRowid, 'create', { nameEn });
      return db.prepare('SELECT * FROM departments WHERE id = ?').get(Number(r.lastInsertRowid));
    });
  },

  updateDepartment(db, id, raw) {
    return transaction(db, () => {
      const cur = db.prepare('SELECT * FROM departments WHERE id = ?').get(Number(id));
      if (!cur) throw notFound('Department not found');
      const parentId = refId(raw.parentId);
      if (parentId === cur.id) throw bad('A department cannot be its own parent');
      exists(db, 'departments', parentId, 'Parent department');
      if (parentId) {
        let c = parentId;
        for (let i = 0; c && i < 1000; i++) {
          if (c === cur.id) throw bad('A department cannot be nested under one of its own sub-departments');
          c = db.prepare('SELECT parent_id FROM departments WHERE id = ?').get(c)?.parent_id ?? null;
        }
      }
      const headId = refId(raw.headEmployeeId);
      exists(db, 'employees', headId, 'Department head');
      const nameEn = text(raw.nameEn ?? raw.name, 120) || cur.name_en;
      if (nameEn !== cur.name_en && db.prepare('SELECT 1 FROM departments WHERE name_en = ? AND id <> ?').get(nameEn, cur.id)) {
        throw conflict(`Department "${nameEn}" already exists`);
      }
      db.prepare('UPDATE departments SET name_en=?, name_ar=?, parent_id=?, head_employee_id=?, is_group=? WHERE id=?').run(
        nameEn, text(raw.nameAr, 120), parentId, headId, raw.isGroup ? 1 : 0, cur.id,
      );
      audit(db, 'department', cur.id, 'update', { nameEn });
      return db.prepare('SELECT * FROM departments WHERE id = ?').get(cur.id);
    });
  },

  removeDepartment(db, id) {
    return transaction(db, () => {
      const d = db.prepare('SELECT * FROM departments WHERE id = ?').get(Number(id));
      if (!d) throw notFound('Department not found');
      if (db.prepare('SELECT 1 FROM departments WHERE parent_id = ? LIMIT 1').get(d.id)) throw conflict(`${d.name_en} has sub-departments. Move or delete them first.`);
      if (db.prepare('SELECT 1 FROM employees WHERE department_id = ? LIMIT 1').get(d.id)) throw conflict(`${d.name_en} still has employees. Move them to another department first.`);
      db.prepare('DELETE FROM departments WHERE id = ?').run(d.id);
      return { ok: true };
    });
  },

};
