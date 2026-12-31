// Advanced data import: CSV / Excel (.xlsx) upload -> column mapping -> validation
// preview -> commit. Datasets: employees and departments. The same employee rules
// (validateEmployee / peopleService.create/update) are reused, so imports can never
// create a record the forms would reject.
import ExcelJS from 'exceljs';
import { bad } from '../core/errors.js';
import { normalizeSearch } from '../core/text.js';
import {
  peopleService, validateEmployee, employeeToRaw, fullName, employeeLabel,
  EMPLOYEE_STATUSES,
} from './people.js';
import { buildCsv } from './export.js';

export const MAX_IMPORT_ROWS = 5000;

// ---------- file parsing ----------

function parseCsvRows(text, delimiter) {
  let s = String(text ?? '');
  if (s.charCodeAt(0) === 0xFEFF) s = s.slice(1);
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  const endRow = () => { row.push(cell); rows.push(row); row = []; cell = ''; };
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (quoted) {
      if (ch === '"') {
        if (s[i + 1] === '"') { cell += '"'; i++; } else quoted = false;
      } else cell += ch;
    } else if (ch === '"' && cell === '') {
      quoted = true;
    } else if (ch === delimiter) {
      row.push(cell); cell = '';
    } else if (ch === '\n') {
      endRow();
    } else if (ch === '\r') {
      if (s[i + 1] !== '\n') endRow();
    } else cell += ch;
  }
  if (cell !== '' || row.length) endRow();
  return rows;
}

function detectDelimiter(text) {
  const firstLine = String(text).split(/\r?\n/, 1)[0] ?? '';
  let best = ',';
  let bestCount = -1;
  for (const d of [',', ';', '\t']) {
    const n = firstLine.split(d).length - 1;
    if (n > bestCount) { bestCount = n; best = d; }
  }
  return best;
}

function xlsxCell(v) {
  if (v == null) return '';
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (typeof v === 'object') {
    if (Array.isArray(v.richText)) return v.richText.map((x) => x.text ?? '').join('');
    if (v.text != null) return String(v.text);
    if (v.result != null) return String(v.result);
    return '';
  }
  return String(v);
}

async function parseXlsxRows(buffer) {
  const wb = new ExcelJS.Workbook();
  try {
    await wb.xlsx.load(buffer);
  } catch {
    throw bad('Could not read this Excel file. Please save it as .xlsx and try again.');
  }
  const ws = wb.worksheets[0];
  if (!ws) throw bad('The workbook has no sheets');
  const rows = [];
  ws.eachRow({ includeEmpty: false }, (r) => {
    rows.push(r.values.slice(1).map(xlsxCell));
  });
  return rows;
}

/**
 * Parses an uploaded CSV or XLSX buffer into { headers, rows } where rows are the
 * data rows (arrays of strings, header row excluded). When dataset is given, a
 * suggested column mapping (field -> header index) is included.
 */
export async function parseImportFile(buffer, fileName = '', dataset = null) {
  if (!buffer || !buffer.length) throw bad('The selected file is empty');
  const isXlsx = buffer[0] === 0x50 && buffer[1] === 0x4B; // ZIP magic
  let rawRows;
  if (isXlsx || /\.xlsx?$/i.test(fileName)) {
    rawRows = await parseXlsxRows(buffer);
  } else {
    const text = buffer.toString('utf8');
    rawRows = parseCsvRows(text, detectDelimiter(text));
  }
  while (rawRows.length && rawRows[rawRows.length - 1].every((c) => String(c).trim() === '')) rawRows.pop();
  if (!rawRows.length) throw bad('The file has no rows');
  const headers = rawRows[0].map((h) => String(h ?? '').trim());
  if (!headers.some(Boolean)) throw bad('The first row must contain column names');
  const rows = rawRows.slice(1);
  if (rows.length > MAX_IMPORT_ROWS) {
    throw bad(`The file has ${rows.length} data rows; the limit is ${MAX_IMPORT_ROWS} rows per import`);
  }
  const out = { headers, rows, rowCount: rows.length };
  if (dataset && FIELDS[dataset]) out.suggestedMapping = suggestMapping(headers, FIELDS[dataset]);
  return out;
}

// ---------- column mapping ----------

const headerKey = (h) => normalizeSearch(h).replace(/[^\p{L}\p{N}]+/gu, '');

const EMPLOYEE_FIELDS = [
  { key: 'employeeNumber', aliases: ['employeeNumber', 'employee number', 'employee id', 'emp id', 'id', 'code', 'الرقم الوظيفي', 'الرقم', 'الكود'] },
  { key: 'title', aliases: ['title', 'epithet', 'byname', 'اللقب'] },
  { key: 'firstName', aliases: ['firstName', 'first name', 'الاسم الأول', 'الاسم'] },
  { key: 'middleName', aliases: ['middleName', 'middle name', 'الاسم الأوسط', 'الاسم الثاني'] },
  { key: 'lastName', aliases: ['lastName', 'last name', 'الاسم الأخير', 'اسم العائلة'] },
  { key: 'familyName', aliases: ['familyName', 'family name', 'surname', 'العائلة', 'اللقب العائلي'] },
  { key: 'fullNameAr', aliases: ['fullNameAr', 'full name (arabic)', 'arabic name', 'name ar', 'الاسم بالعربية', 'الاسم الكامل بالعربية'] },
  { key: 'maritalStatus', aliases: ['maritalStatus', 'marital status', 'الحالة الاجتماعية'] },
  { key: 'status', aliases: ['status', 'الحالة'] },
  { key: 'department', aliases: ['department', 'department name', 'القسم', 'الإدارة'] },
  { key: 'reportsTo', aliases: ['reportsTo', 'reports to', 'reports to (employee id)', 'reports to employee id', 'manager', 'manager employee id', 'المدير', 'المدير المباشر'] },
  { key: 'leaveApprover', aliases: ['leaveApprover', 'leave approver', 'leave approver (employee id)', 'approver', 'معتمد الإجازة', 'المشرف'] },
  { key: 'joiningDate', aliases: ['joiningDate', 'joining date', 'hire date', 'تاريخ التعيين', 'تاريخ الالتحاق'] },
  { key: 'relievingDate', aliases: ['relievingDate', 'relieving date', 'last working day', 'تاريخ انتهاء الخدمة'] },
  { key: 'email', aliases: ['email', 'e-mail', 'البريد الإلكتروني', 'البريد'] },
  { key: 'phone', aliases: ['phone', 'mobile', 'الهاتف', 'رقم الجوال', 'الجوال'] },
  { key: 'deviceId', aliases: ['deviceId', 'device id', 'device', 'رقم الجهاز', 'الجهاز'] },
];

const DEPARTMENT_FIELDS = [
  { key: 'nameEn', aliases: ['nameEn', 'name (en)', 'name_en', 'department name', 'الاسم بالإنجليزية', 'اسم القسم'] },
  { key: 'nameAr', aliases: ['nameAr', 'name (ar)', 'name_ar', 'الاسم بالعربية', 'اسم القسم بالعربية'] },
  { key: 'parent', aliases: ['parent', 'parent department', 'parent name', 'القسم الرئيسي', 'القسم الأب'] },
  { key: 'head', aliases: ['head', 'head of department', 'department head', 'head (employee id)', 'head employee id', 'head employee number', 'رئيس القسم', 'مدير القسم'] },
];

export const FIELDS = { employees: EMPLOYEE_FIELDS, departments: DEPARTMENT_FIELDS };

export function suggestMapping(headers, fields) {
  const used = new Set();
  const mapping = {};
  for (const f of fields) {
    const wanted = new Set([headerKey(f.key), ...f.aliases.map(headerKey)]);
    let found = null;
    headers.forEach((h, i) => {
      if (found == null && !used.has(i) && wanted.has(headerKey(h))) found = i;
    });
    mapping[f.key] = found;
    if (found != null) used.add(found);
  }
  return mapping;
}

// ---------- value normalisation ----------

function aliasLookup(map) {
  const byNormalized = new Map([...map.entries()].map(([k, v]) => [normalizeSearch(k), v]));
  return (s) => map.get(s.toLowerCase()) ?? map.get(s) ?? map.get(normalizeSearch(s)) ?? byNormalized.get(normalizeSearch(s));
}

const statusAlias = aliasLookup(new Map([
  ['نشط', 'Active'], ['عامل', 'Active'], ['غير نشط', 'Inactive'], ['موقوف', 'Suspended'],
  ['تحت الإنذار', 'On Notice'], ['على الإشعار', 'On Notice'], ['غادر', 'Left'], ['مستقيل', 'Left'],
]));
function normStatus(v) {
  const s = String(v ?? '').trim();
  if (!s) return 'Active';
  const hit = EMPLOYEE_STATUSES.find((x) => x.toLowerCase() === s.toLowerCase());
  return hit ?? statusAlias(s) ?? s;
}

const maritalAlias = aliasLookup(new Map([
  ['single', 'Single'], ['married', 'Married'],
  ['أعزب', 'Single'], ['عزباء', 'Single'], ['متزوج', 'Married'], ['متزوجة', 'Married'],
]));
function normMarital(v) {
  const s = String(v ?? '').trim();
  if (!s) return '';
  return maritalAlias(s) ?? s;
}

function normDate(v, format = 'DMY') {
  const s = String(v ?? '').trim();
  if (!s) return '';
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  const m = s.match(/^(\d{1,2})[/.\-](\d{1,2})[/.\-](\d{4})$/);
  if (m) {
    const [, a, b, y] = m.map(Number);
    // A-22: ambiguous slash dates follow the importer's chosen format (default
    // DMY, common in EN/AR sheets); an impossible first component flips over.
    const [d, mo] = format === 'MDY' && a <= 12 ? [b, a] : [a, b];
    return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  }
  if (/^\d{5}(\.\d+)?$/.test(s)) {
    const serial = Number(s);
    if (serial > 20000 && serial < 80000) {
      const d = new Date(Date.UTC(1899, 11, 30) + serial * 86400000);
      return d.toISOString().slice(0, 10);
    }
  }
  return s; // let the validator produce the standard message
}

// ---------- shared planning helpers ----------

function cellGetter(payload) {
  const { rows = [], mapping = {} } = payload;
  return (cells, key) => {
    const idx = mapping[key];
    if (idx == null) return '';
    return String(cells[Number(idx)] ?? '').trim();
  };
}

function departmentLookup(db) {
  const byId = new Map();
  const byName = new Map();
  for (const d of db.prepare('SELECT id, name_en, name_ar FROM departments').all()) {
    byId.set(d.id, d);
    for (const n of [d.name_en, d.name_ar]) {
      if (n && !byName.has(headerKey(n))) byName.set(headerKey(n), d.id);
    }
  }
  return { byId, byName };
}

function employeeNumberLookup(db) {
  const byNumber = new Map();
  for (const e of db.prepare('SELECT id, employee_number FROM employees').all()) {
    byNumber.set(e.employee_number, e.id);
  }
  return byNumber;
}

// ---------- employees ----------

function planEmployees(db, payload) {
  const rows = payload.rows ?? [];
  const options = payload.options ?? {};
  const get = cellGetter(payload);
  const depts = departmentLookup(db);
  const existingByNumber = new Map(
    db.prepare('SELECT * FROM employees').all().map((e) => [e.employee_number, e]),
  );
  const fileNumbers = new Map(); // employeeNumber -> first row index
  rows.forEach((cells, i) => {
    const n = get(cells, 'employeeNumber');
    if (n && !fileNumbers.has(n)) fileNumbers.set(n, i);
  });

  const planned = [];
  rows.forEach((cells, i) => {
    const rowNo = i + 2;
    const errors = [];
    const warnings = [];
    const raw = {
      employeeNumber: get(cells, 'employeeNumber'),
      title: get(cells, 'title'),
      firstName: get(cells, 'firstName'),
      middleName: get(cells, 'middleName'),
      lastName: get(cells, 'lastName'),
      familyName: get(cells, 'familyName'),
      fullNameAr: get(cells, 'fullNameAr'),
      maritalStatus: normMarital(get(cells, 'maritalStatus')),
      status: normStatus(get(cells, 'status')),
      departmentId: null,
      reportsToId: null,
      leaveApproverId: null,
      joiningDate: normDate(get(cells, 'joiningDate'), options.dateFormat),
      relievingDate: normDate(get(cells, 'relievingDate'), options.dateFormat) || null,
      email: get(cells, 'email'),
      phone: get(cells, 'phone'),
      deviceId: get(cells, 'deviceId'),
    };

    // department: ID, existing name (EN/AR), or a new department to create
    let pendingDept = null;
    const deptVal = get(cells, 'department');
    if (deptVal) {
      if (/^\d+$/.test(deptVal) && depts.byId.has(Number(deptVal))) {
        raw.departmentId = Number(deptVal);
      } else if (depts.byName.has(headerKey(deptVal))) {
        raw.departmentId = depts.byName.get(headerKey(deptVal));
      } else if (/^\d+$/.test(deptVal)) {
        errors.push(`Department #${deptVal} was not found`);
      } else if (options.createDepartments) {
        pendingDept = deptVal;
        warnings.push(`Department "${deptVal}" will be created`);
      } else {
        errors.push(`Department "${deptVal}" was not found`);
      }
    }

    // manager / approver references (employee number, or numeric ID)
    const reportsToRef = get(cells, 'reportsTo');
    const approverRef = get(cells, 'leaveApprover');
    const resolveRef = (ref, label) => {
      if (!ref) return null;
      if (ref === raw.employeeNumber) { errors.push(`${label} cannot be the employee themselves`); return null; }
      if (existingByNumber.has(ref)) return existingByNumber.get(ref).id;
      if (/^\d+$/.test(ref)) {
        const hit = db.prepare('SELECT id FROM employees WHERE id = ?').get(Number(ref));
        if (hit) return hit.id;
      }
      if (fileNumbers.has(ref)) return 'pending-file';
      errors.push(`${label} "${ref}" was not found`);
      return null;
    };
    const mgrId = resolveRef(reportsToRef, 'Manager');
    if (typeof mgrId === 'number') raw.reportsToId = mgrId;
    const appId = resolveRef(approverRef, 'Leave approver');
    if (typeof appId === 'number') raw.leaveApproverId = appId;

    // duplicates
    let action = 'create';
    const existing = raw.employeeNumber ? existingByNumber.get(raw.employeeNumber) : null;
    if (raw.employeeNumber && fileNumbers.get(raw.employeeNumber) !== i) {
      errors.push(`Duplicate Employee ID in this file (first on row ${fileNumbers.get(raw.employeeNumber) + 2})`);
    }
    if (existing) action = options.updateExisting ? 'update' : 'duplicate';

    if (action === 'update' && existing) {
      // merge: only fields actually present in the file overwrite the stored record
      const merged = employeeToRaw(existing);
      for (const [k, v] of Object.entries(raw)) {
        if (k === 'status' && !get(cells, 'status')) continue; // blank status must not reset the record
        if (v !== '' && v != null) merged[k] = v;
      }
      if (deptVal && raw.departmentId != null) merged.departmentId = raw.departmentId;
      Object.assign(raw, merged, { employeeNumber: existing.employee_number });
    }

    if (action !== 'duplicate' && !errors.length) {
      try {
        validateEmployee(db, raw, action === 'update' && existing ? existing.id : null);
      } catch (e) {
        errors.push(e.message);
      }
    }

    const label = employeeLabel({
      title: raw.title,
      full_name: fullName({ first_name: raw.firstName, middle_name: raw.middleName, last_name: raw.lastName, family_name: raw.familyName }),
    });
    const status = errors.length ? 'error' : action === 'duplicate' ? 'duplicate' : action === 'update' ? 'update' : 'ready';
    planned.push({
      row: rowNo, status, action, errors, warnings, raw,
      pendingDept, reportsToRef, approverRef,
      existingId: existing?.id ?? null,
      employeeNumber: raw.employeeNumber,
      label: label || raw.firstName || '(unnamed)',
      department: pendingDept ?? (raw.departmentId ? (depts.byId.get(raw.departmentId)?.name_en ?? String(raw.departmentId)) : ''),
    });
  });
  return planned;
}

function summarize(plan) {
  const s = { total: plan.length, ready: 0, update: 0, duplicate: 0, error: 0, departmentsToCreate: [] };
  const seenDept = new Set();
  for (const p of plan) {
    s[p.status]++;
    if (p.pendingDept && !seenDept.has(p.pendingDept)) {
      seenDept.add(p.pendingDept);
      s.departmentsToCreate.push(p.pendingDept);
    }
  }
  return s;
}

export function previewEmployees(db, payload) {
  const plan = planEmployees(db, payload);
  return {
    rows: plan.map((p) => ({
      row: p.row, status: p.status, errors: p.errors, warnings: p.warnings,
      employeeNumber: p.employeeNumber, label: p.label, department: p.department,
      // Parsed dates are shown in the preview so the chosen format is verifiable (A-22).
      joiningDate: p.raw?.joiningDate ?? null, relievingDate: p.raw?.relievingDate ?? null,
    })),
    summary: summarize(plan),
  };
}

export function commitEmployees(db, payload) {
  const plan = planEmployees(db, payload);
  const byNumber = employeeNumberLookup(db);
  const departmentsCreated = [];

  // create any missing departments first (once per name)
  const deptIdByName = new Map();
  for (const p of plan) {
    if (!p.pendingDept || deptIdByName.has(p.pendingDept)) continue;
    try {
      const d = peopleService.createDepartment(db, { nameEn: p.pendingDept });
      deptIdByName.set(p.pendingDept, d.id);
      departmentsCreated.push(p.pendingDept);
    } catch { /* surfaced per-row during creation below */ }
  }

  const created = [];
  const updated = [];
  const skipped = [];
  const failed = [];
  for (const p of plan) {
    if (p.status === 'error') { skipped.push({ row: p.row, label: p.label, reason: p.errors.join('; ') }); continue; }
    if (p.status === 'duplicate') { skipped.push({ row: p.row, label: p.label, reason: `Employee ID ${p.employeeNumber} already exists` }); continue; }
    const raw = { ...p.raw };
    if (p.pendingDept) {
      const id = deptIdByName.get(p.pendingDept);
      if (!id) { failed.push({ row: p.row, label: p.label, error: `Department "${p.pendingDept}" could not be created` }); continue; }
      raw.departmentId = id;
    }
    p._rawUsed = raw;
    try {
      if (p.action === 'update') {
        const emp = peopleService.update(db, p.existingId, raw);
        updated.push({ employeeNumber: emp.employee_number, id: emp.id });
        p._id = emp.id;
      } else {
        const emp = peopleService.create(db, raw);
        created.push({ employeeNumber: emp.employee_number, id: emp.id });
        byNumber.set(emp.employee_number, emp.id);
        p._id = emp.id;
      }
    } catch (e) {
      failed.push({ row: p.row, label: p.label, error: e.message });
    }
  }

  // second pass: link managers / approvers now that every employee exists
  let linked = 0;
  const linkFailed = [];
  const resolveNow = (ref) => {
    if (!ref) return null;
    if (byNumber.has(ref)) return byNumber.get(ref);
    if (/^\d+$/.test(ref)) return Number(ref);
    return null;
  };
  for (const p of plan) {
    if (!p._id || (!p.reportsToRef && !p.approverRef)) continue;
    const patch = { ...p._rawUsed };
    let changed = false;
    if (p.reportsToRef) {
      const id = resolveNow(p.reportsToRef);
      if (id && id !== p._id) { patch.reportsToId = id; changed = true; }
      else linkFailed.push({ row: p.row, label: p.label, error: `Manager "${p.reportsToRef}" could not be linked` });
    }
    if (p.approverRef) {
      const id = resolveNow(p.approverRef);
      if (id && id !== p._id) { patch.leaveApproverId = id; changed = true; }
      else linkFailed.push({ row: p.row, label: p.label, error: `Leave approver "${p.approverRef}" could not be linked` });
    }
    if (!changed) continue;
    try {
      peopleService.update(db, p._id, patch);
      linked++;
    } catch (e) {
      linkFailed.push({ row: p.row, label: p.label, error: e.message });
    }
  }
  return { created, updated, skipped, failed, departmentsCreated, linked, linkFailed };
}

// ---------- departments ----------

function planDepartments(db, payload) {
  const rows = payload.rows ?? [];
  const get = cellGetter(payload);
  const depts = departmentLookup(db);
  const existingByNumber = employeeNumberLookup(db);
  const fileNames = new Map();
  rows.forEach((cells, i) => {
    const n = headerKey(get(cells, 'nameEn'));
    if (n && !fileNames.has(n)) fileNames.set(n, i);
  });

  return rows.map((cells, i) => {
    const rowNo = i + 2;
    const errors = [];
    const nameEn = get(cells, 'nameEn');
    const nameAr = get(cells, 'nameAr');
    const parentRef = get(cells, 'parent');
    const headRef = get(cells, 'head');
    if (!nameEn) errors.push('Department name (English) is required');
    let status = 'ready';
    if (nameEn && depts.byName.has(headerKey(nameEn))) { status = 'duplicate'; errors.push(`Department "${nameEn}" already exists`); }
    if (nameEn && fileNames.get(headerKey(nameEn)) !== i) { status = 'error'; errors.push('Duplicate department name in this file'); }
    if (parentRef) {
      const known = depts.byName.has(headerKey(parentRef)) || /^\d+$/.test(parentRef) || fileNames.has(headerKey(parentRef));
      if (!known) errors.push(`Parent department "${parentRef}" was not found`);
      if (headerKey(parentRef) === headerKey(nameEn)) errors.push('A department cannot be its own parent');
    }
    if (headRef) {
      const known = existingByNumber.has(headRef) || /^\d+$/.test(headRef);
      if (!known) errors.push(`Department head "${headRef}" was not found`);
    }
    return {
      row: rowNo, status: errors.length && status === 'ready' ? 'error' : status,
      errors, warnings: [], nameEn, nameAr, parentRef, headRef, label: nameEn || '(unnamed)',
    };
  });
}

function deptSummary(plan) {
  const s = { total: plan.length, ready: 0, update: 0, duplicate: 0, error: 0, departmentsToCreate: [] };
  for (const p of plan) s[p.status]++;
  return s;
}

export function previewDepartments(db, payload) {
  const plan = planDepartments(db, payload);
  return {
    rows: plan.map((p) => ({ row: p.row, status: p.status, errors: p.errors, warnings: p.warnings, label: p.label, department: '' })),
    summary: deptSummary(plan),
  };
}

export function commitDepartments(db, payload) {
  const plan = planDepartments(db, payload);
  const depts = departmentLookup(db);
  const byNumber = employeeNumberLookup(db);
  const created = [];
  const skipped = [];
  const failed = [];
  const idByNameKey = new Map();

  const resolveDeptRef = (ref) => {
    if (!ref) return null;
    if (/^\d+$/.test(ref) && depts.byId.has(Number(ref))) return Number(ref);
    if (depts.byName.has(headerKey(ref))) return depts.byName.get(headerKey(ref));
    return idByNameKey.get(headerKey(ref)) ?? null;
  };

  for (const p of plan) {
    if (p.status === 'duplicate') { skipped.push({ row: p.row, label: p.label, reason: p.errors.join('; ') }); continue; }
    if (p.status === 'error') { skipped.push({ row: p.row, label: p.label, reason: p.errors.join('; ') }); continue; }
    try {
      const d = peopleService.createDepartment(db, { nameEn: p.nameEn, nameAr: p.nameAr });
      created.push({ nameEn: d.name_en, id: d.id });
      idByNameKey.set(headerKey(p.nameEn), d.id);
      p._id = d.id;
    } catch (e) {
      failed.push({ row: p.row, label: p.label, error: e.message });
    }
  }

  let linked = 0;
  const linkFailed = [];
  for (const p of plan) {
    if (!p._id || (!p.parentRef && !p.headRef)) continue;
    const cur = db.prepare('SELECT * FROM departments WHERE id = ?').get(p._id);
    const patch = {
      nameEn: cur.name_en, nameAr: cur.name_ar, isGroup: cur.is_group ? 1 : 0,
      parentId: cur.parent_id, headEmployeeId: cur.head_employee_id,
    };
    let changed = false;
    if (p.parentRef) {
      const id = resolveDeptRef(p.parentRef);
      if (id && id !== p._id) { patch.parentId = id; changed = true; }
      else linkFailed.push({ row: p.row, label: p.label, error: `Parent department "${p.parentRef}" could not be linked` });
    }
    if (p.headRef) {
      const id = byNumber.has(p.headRef) ? byNumber.get(p.headRef) : (/^\d+$/.test(p.headRef) ? Number(p.headRef) : null);
      if (id) { patch.headEmployeeId = id; changed = true; }
      else linkFailed.push({ row: p.row, label: p.label, error: `Department head "${p.headRef}" could not be linked` });
    }
    if (!changed) continue;
    try {
      peopleService.updateDepartment(db, p._id, patch);
      linked++;
    } catch (e) {
      linkFailed.push({ row: p.row, label: p.label, error: e.message });
    }
  }
  return { created, updated: [], skipped, failed, departmentsCreated: [], linked, linkFailed };
}

// ---------- templates ----------

const TEMPLATES = {
  employees: {
    headers: ['Employee ID', 'Title', 'First name', 'Middle name', 'Last name', 'Family name', 'Name (AR)', 'Marital status', 'Status', 'Department', 'Reports to (Employee ID)', 'Joining date', 'Relieving date', 'Email', 'Phone', 'Device ID'],
    example: ['EMP-1001', 'Dr', 'Sara', 'Ali', 'Khalil', 'Saleh', '', 'Married', 'Active', 'Operations', 'EMP-0001', '2026-01-05', '', 'sara@example.com', '', ''],
  },
  departments: {
    headers: ['Department name', 'الاسم بالعربية', 'Parent department', 'Head (Employee ID)'],
    example: ['Human Resources', 'الموارد البشرية', '', 'EMP-0001'],
  },
};

export function importTemplate(dataset, today) {
  const t = TEMPLATES[dataset];
  if (!t) throw bad('Unknown import dataset');
  return {
    csv: true,
    filename: `import-template-${dataset}.csv`,
    body: buildCsv({ columns: t.headers.map((label) => ({ label })), rows: [t.example], opts: {}, today }),
  };
}
