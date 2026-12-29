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
  return [e.title, e.first_name, e.middle_name, e.last_name].filter(Boolean).join(' ');
}

function validateEmployee(db, raw, selfId = null) {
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
    branchId: refId(raw.branchId),
    designationId: refId(raw.designationId),
    reportsToId: refId(raw.reportsToId),
    leaveApproverId: refId(raw.leaveApproverId),
    holidayListId: refId(raw.holidayListId),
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
  exists(db, 'branches', v.branchId, 'Branch');
  exists(db, 'designations', v.designationId, 'Designation');
  exists(db, 'employees', v.reportsToId, 'Manager');
  exists(db, 'employees', v.leaveApproverId, 'Leave approver');
  exists(db, 'holiday_lists', v.holidayListId, 'Holiday list');
  return v;
}

function searchKey(v, number) {
  return normalizeSearch([number, v.firstName, v.middleName, v.lastName, v.familyName, v.fullNameAr, v.maritalStatus, v.email, v.phone, v.deviceId].join(' '));
}

/** Maps a stored employee row back to the camelCase input shape used by validate/update. */
function employeeToRaw(e) {
  return {
    employeeNumber: e.employee_number, title: e.title, firstName: e.first_name, middleName: e.middle_name,
    lastName: e.last_name, familyName: e.family_name, fullNameAr: e.full_name_ar,
    maritalStatus: e.marital_status ?? '', status: e.status,
    departmentId: e.department_id, branchId: e.branch_id, designationId: e.designation_id,
    reportsToId: e.reports_to_id, leaveApproverId: e.leave_approver_id, holidayListId: e.holiday_list_id,
    joiningDate: e.joining_date, relievingDate: e.relieving_date, deviceId: e.device_id,
    phone: e.phone, email: e.email,
  };
}

const LIST_SQL = `
  SELECT e.id, e.employee_number, e.title, e.first_name, e.middle_name, e.last_name, e.family_name, e.full_name_ar,
         e.marital_status, e.status, e.joining_date, e.relieving_date, e.email, e.phone, e.device_id,
         e.department_id, e.branch_id, e.designation_id, e.reports_to_id, e.leave_approver_id, e.holiday_list_id,
         d.name_en AS department_en, d.name_ar AS department_ar,
         b.name_en AS branch_en, g.name_en AS designation_en,
         trim(e.title || ' ' || e.first_name || ' ' || e.middle_name || ' ' || e.last_name) AS full_name
  FROM employees e
  LEFT JOIN departments d ON d.id = e.department_id
  LEFT JOIN branches b ON b.id = e.branch_id
  LEFT JOIN designations g ON g.id = e.designation_id`;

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
    for (const [key, col] of [['departmentId', 'department_id'], ['branchId', 'branch_id'], ['designationId', 'designation_id']]) {
      if (f[key]) {
        where.push(`e.${col} = ?`);
        args.push(Number(f[key]));
      }
    }
    const limit = Math.min(Number(f.limit) || 500, 5000);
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
        const next = Number(getSetting(db, 'employee_series_next') ?? '1');
        number = `${prefix}${String(next).padStart(4, '0')}`;
        setSetting(db, 'employee_series_next', next + 1);
      }
      const now = new Date().toISOString();
      const r = db
        .prepare(
          `INSERT INTO employees (employee_number, title, first_name, middle_name, last_name, family_name, full_name_ar, marital_status, status,
             department_id, branch_id, designation_id, reports_to_id, leave_approver_id, holiday_list_id,
             joining_date, relieving_date, device_id, phone, email, search_key, created_at, updated_at)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        )
        .run(number, v.title, v.firstName, v.middleName, v.lastName, v.familyName, v.fullNameAr, v.maritalStatus, v.status,
          v.departmentId, v.branchId, v.designationId, v.reportsToId, v.leaveApproverId, v.holidayListId,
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
      const v = validateEmployee(db, { ...raw, employeeNumber: cur.employee_number }, cur.id);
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
           department_id=?, branch_id=?, designation_id=?, reports_to_id=?, leave_approver_id=?, holiday_list_id=?,
           joining_date=?, relieving_date=?, device_id=?, phone=?, email=?, search_key=?, updated_at=?
         WHERE id = ?`,
      ).run(v.title, v.firstName, v.middleName, v.lastName, v.familyName, v.fullNameAr, v.maritalStatus, v.status,
        v.departmentId, v.branchId, v.designationId, v.reportsToId, v.leaveApproverId, v.holidayListId,
        v.joiningDate, v.relievingDate, v.deviceId, v.phone, v.email, searchKey(v, cur.employee_number),
        new Date().toISOString(), cur.id);
      const FIELD_MAP = { title: 'title', firstName: 'first_name', middleName: 'middle_name', lastName: 'last_name', familyName: 'family_name', fullNameAr: 'full_name_ar', maritalStatus: 'marital_status', status: 'status', departmentId: 'department_id', branchId: 'branch_id', designationId: 'designation_id', reportsToId: 'reports_to_id', leaveApproverId: 'leave_approver_id', holidayListId: 'holiday_list_id', joiningDate: 'joining_date', relievingDate: 'relieving_date', deviceId: 'device_id', phone: 'phone', email: 'email' };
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
              p.name_en AS parent_en, h.first_name || ' ' || h.last_name AS head_name,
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

  // ---- Branches and designations ----
  listBranches(db) { return db.prepare('SELECT * FROM branches ORDER BY name_en').all(); },
  listDesignations(db) { return db.prepare('SELECT * FROM designations ORDER BY name_en').all(); },
  createBranch(db, raw) {
    return transaction(db, () => {
      const nameEn = text(raw.nameEn ?? raw.name, 120);
      if (!nameEn) throw bad('Branch name is required');
      if (db.prepare('SELECT 1 FROM branches WHERE name_en = ?').get(nameEn)) throw conflict(`Branch "${nameEn}" already exists`);
      const r = db.prepare('INSERT INTO branches (name_en, name_ar) VALUES (?, ?)').run(nameEn, text(raw.nameAr, 120));
      audit(db, 'branch', r.lastInsertRowid, 'create', { nameEn });
      return db.prepare('SELECT * FROM branches WHERE id = ?').get(Number(r.lastInsertRowid));
    });
  },
  updateBranch(db, id, raw) {
    return transaction(db, () => {
      const cur = db.prepare('SELECT * FROM branches WHERE id = ?').get(Number(id));
      if (!cur) throw notFound('Branch not found');
      const nameEn = text(raw.nameEn ?? raw.name, 120) || cur.name_en;
      if (nameEn !== cur.name_en && db.prepare('SELECT 1 FROM branches WHERE name_en = ? AND id <> ?').get(nameEn, cur.id)) throw conflict(`Branch "${nameEn}" already exists`);
      db.prepare('UPDATE branches SET name_en = ?, name_ar = ? WHERE id = ?').run(nameEn, text(raw.nameAr, 120), cur.id);
      return db.prepare('SELECT * FROM branches WHERE id = ?').get(cur.id);
    });
  },
  removeBranch(db, id) {
    return transaction(db, () => {
      const cur = db.prepare('SELECT * FROM branches WHERE id = ?').get(Number(id));
      if (!cur) throw notFound('Branch not found');
      if (db.prepare('SELECT 1 FROM employees WHERE branch_id = ? LIMIT 1').get(cur.id)) throw conflict(`${cur.name_en} still has employees. Move them to another branch first.`);
      db.prepare('DELETE FROM branches WHERE id = ?').run(cur.id);
      audit(db, 'branch', cur.id, 'delete');
      return { ok: true };
    });
  },
  createDesignation(db, raw) {
    return transaction(db, () => {
      const nameEn = text(raw.nameEn ?? raw.name, 120);
      if (!nameEn) throw bad('Designation name is required');
      if (db.prepare('SELECT 1 FROM designations WHERE name_en = ?').get(nameEn)) throw conflict(`Designation "${nameEn}" already exists`);
      const r = db.prepare('INSERT INTO designations (name_en, name_ar) VALUES (?, ?)').run(nameEn, text(raw.nameAr, 120));
      audit(db, 'designation', r.lastInsertRowid, 'create', { nameEn });
      return db.prepare('SELECT * FROM designations WHERE id = ?').get(Number(r.lastInsertRowid));
    });
  },
  updateDesignation(db, id, raw) {
    return transaction(db, () => {
      const cur = db.prepare('SELECT * FROM designations WHERE id = ?').get(Number(id));
      if (!cur) throw notFound('Designation not found');
      const nameEn = text(raw.nameEn ?? raw.name, 120) || cur.name_en;
      if (nameEn !== cur.name_en && db.prepare('SELECT 1 FROM designations WHERE name_en = ? AND id <> ?').get(nameEn, cur.id)) throw conflict(`Designation "${nameEn}" already exists`);
      db.prepare('UPDATE designations SET name_en = ?, name_ar = ? WHERE id = ?').run(nameEn, text(raw.nameAr, 120), cur.id);
      return db.prepare('SELECT * FROM designations WHERE id = ?').get(cur.id);
    });
  },
  removeDesignation(db, id) {
    return transaction(db, () => {
      const cur = db.prepare('SELECT * FROM designations WHERE id = ?').get(Number(id));
      if (!cur) throw notFound('Designation not found');
      if (db.prepare('SELECT 1 FROM employees WHERE designation_id = ? LIMIT 1').get(cur.id)) throw conflict(`${cur.name_en} still has employees. Move them to another designation first.`);
      db.prepare('DELETE FROM designations WHERE id = ?').run(cur.id);
      audit(db, 'designation', cur.id, 'delete');
      return { ok: true };
    });
  },
};

// ---- Holiday lists ----
export const holidayService = {
  lists(db) {
    return db.prepare(
      `SELECT h.*, (SELECT COUNT(*) FROM holidays x WHERE x.holiday_list_id = h.id) AS holiday_count
       FROM holiday_lists h ORDER BY from_date DESC`,
    ).all();
  },
  holidays(db, listId) {
    return db.prepare('SELECT * FROM holidays WHERE holiday_list_id = ? ORDER BY holiday_date').all(Number(listId));
  },
  createList(db, raw) {
    return transaction(db, () => {
      const name = text(raw.name, 120);
      if (!name) throw bad('Holiday list name is required');
      if (!isDate(raw.fromDate) || !isDate(raw.toDate)) throw bad('Enter the from and to dates');
      if (raw.fromDate > raw.toDate) throw bad('The to date must be on or after the from date');
      const weekly = (Array.isArray(raw.weeklyOff) ? raw.weeklyOff : []).map(Number).filter((n) => Number.isInteger(n) && n >= 0 && n <= 6);
      if (db.prepare('SELECT 1 FROM holiday_lists WHERE name = ?').get(name)) throw conflict(`A holiday list named "${name}" already exists`);
      const r = db.prepare('INSERT INTO holiday_lists (name, from_date, to_date, weekly_off) VALUES (?,?,?,?)').run(
        name, raw.fromDate, raw.toDate, JSON.stringify([...new Set(weekly)].sort()),
      );
      return db.prepare('SELECT * FROM holiday_lists WHERE id = ?').get(Number(r.lastInsertRowid));
    });
  },
  updateList(db, id, raw) {
    return transaction(db, () => {
      const cur = db.prepare('SELECT * FROM holiday_lists WHERE id = ?').get(Number(id));
      if (!cur) throw notFound('Holiday list not found');
      const name = text(raw.name, 120) || cur.name;
      if (name !== cur.name && db.prepare('SELECT 1 FROM holiday_lists WHERE name = ? AND id <> ?').get(name, cur.id)) throw conflict(`A holiday list named "${name}" already exists`);
      const fromDate = raw.fromDate ?? cur.from_date;
      const toDate = raw.toDate ?? cur.to_date;
      if (!isDate(fromDate) || !isDate(toDate)) throw bad('Enter the from and to dates');
      if (fromDate > toDate) throw bad('The to date must be on or after the from date');
      const outside = db.prepare('SELECT COUNT(*) n FROM holidays WHERE holiday_list_id = ? AND (holiday_date < ? OR holiday_date > ?)').get(cur.id, fromDate, toDate).n;
      if (outside) throw bad('This list has holidays outside the new period. Move or delete those holidays first.');
      const weekly = (Array.isArray(raw.weeklyOff) ? raw.weeklyOff : JSON.parse(cur.weekly_off)).map(Number).filter((n) => Number.isInteger(n) && n >= 0 && n <= 6);
      db.prepare('UPDATE holiday_lists SET name = ?, from_date = ?, to_date = ?, weekly_off = ? WHERE id = ?').run(name, fromDate, toDate, JSON.stringify([...new Set(weekly)].sort()), cur.id);
      return db.prepare('SELECT * FROM holiday_lists WHERE id = ?').get(cur.id);
    });
  },
  removeList(db, id) {
    db.prepare('DELETE FROM holiday_lists WHERE id = ?').run(Number(id));
    return { ok: true };
  },
  addHoliday(db, listId, raw) {
    return transaction(db, () => {
      const list = db.prepare('SELECT * FROM holiday_lists WHERE id = ?').get(Number(listId));
      if (!list) throw notFound('Holiday list not found');
      const date = raw.date ?? raw.holidayDate;
      if (!isDate(date)) throw bad('Holiday date is required');
      raw = { ...raw, date };
      if (raw.date < list.from_date || raw.date > list.to_date) throw bad(`The date must be within ${list.from_date} to ${list.to_date}`);
      const en = text(raw.descriptionEn ?? raw.description, 120);
      if (!en) throw bad('Holiday name is required');
      if (db.prepare('SELECT 1 FROM holidays WHERE holiday_list_id = ? AND holiday_date = ?').get(list.id, raw.date)) {
        throw conflict(`${raw.date} is already in this list`);
      }
      const r = db.prepare(
        'INSERT INTO holidays (holiday_list_id, holiday_date, description_en, description_ar, is_optional) VALUES (?,?,?,?,?)',
      ).run(list.id, raw.date, en, text(raw.descriptionAr, 120), raw.isOptional ? 1 : 0);
      return db.prepare('SELECT * FROM holidays WHERE id = ?').get(Number(r.lastInsertRowid));
    });
  },
  removeHoliday(db, id) {
    db.prepare('DELETE FROM holidays WHERE id = ?').run(Number(id));
    return { ok: true };
  },
};

