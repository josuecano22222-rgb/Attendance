// Ordered migrations. Each entry runs once inside a transaction; PRAGMA user_version tracks progress.
export const MIGRATIONS = [
`
CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE departments (
  id INTEGER PRIMARY KEY,
  name_en TEXT NOT NULL UNIQUE,
  name_ar TEXT NOT NULL DEFAULT '',
  parent_id INTEGER REFERENCES departments(id) ON DELETE RESTRICT,
  head_employee_id INTEGER REFERENCES employees(id) ON DELETE SET NULL,
  is_group INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE employees (
  id INTEGER PRIMARY KEY,
  employee_number TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL DEFAULT '',
  first_name TEXT NOT NULL,
  middle_name TEXT NOT NULL DEFAULT '',
  last_name TEXT NOT NULL DEFAULT '',
  family_name TEXT NOT NULL DEFAULT '',
  full_name_ar TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'Active' CHECK (status IN ('Active','Inactive','Suspended','On Notice','Left')),
  department_id INTEGER REFERENCES departments(id) ON DELETE SET NULL,
  reports_to_id INTEGER REFERENCES employees(id) ON DELETE SET NULL,
  leave_approver_id INTEGER REFERENCES employees(id) ON DELETE SET NULL,
  joining_date TEXT NOT NULL,
  relieving_date TEXT,
  device_id TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL DEFAULT '',
  search_key TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK (relieving_date IS NULL OR relieving_date >= joining_date),
  CHECK (reports_to_id IS NULL OR reports_to_id <> id)
);
CREATE INDEX idx_employees_search ON employees(search_key);
CREATE INDEX idx_employees_department ON employees(department_id);

CREATE TABLE leave_types (
  id INTEGER PRIMARY KEY,
  name_en TEXT NOT NULL UNIQUE,
  name_ar TEXT NOT NULL DEFAULT '',
  max_leaves_per_period REAL NOT NULL DEFAULT 0 CHECK (max_leaves_per_period >= 0),
  applicable_after_days INTEGER NOT NULL DEFAULT 0,
  max_continuous_days INTEGER NOT NULL DEFAULT 0,
  is_lwp INTEGER NOT NULL DEFAULT 0,
  is_optional INTEGER NOT NULL DEFAULT 0,
  is_compensatory INTEGER NOT NULL DEFAULT 0,
  allow_negative INTEGER NOT NULL DEFAULT 0,
  allow_half_day INTEGER NOT NULL DEFAULT 1,
  carry_forward INTEGER NOT NULL DEFAULT 0,
  carry_forward_max REAL NOT NULL DEFAULT 0,
  carry_forward_expiry_days INTEGER NOT NULL DEFAULT 0,
  earned_leave INTEGER NOT NULL DEFAULT 0,
  earned_frequency TEXT NOT NULL DEFAULT '',
  encashable INTEGER NOT NULL DEFAULT 0,
  color TEXT NOT NULL DEFAULT '#2563eb',
  icon TEXT NOT NULL DEFAULT 'calendar',
  is_active INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE leave_policies (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'Draft' CHECK (status IN ('Draft','Submitted')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE leave_policy_rows (
  id INTEGER PRIMARY KEY,
  policy_id INTEGER NOT NULL REFERENCES leave_policies(id) ON DELETE CASCADE,
  leave_type_id INTEGER NOT NULL REFERENCES leave_types(id) ON DELETE RESTRICT,
  annual_allocation REAL NOT NULL CHECK (annual_allocation >= 0),
  UNIQUE (policy_id, leave_type_id)
);

CREATE TABLE leave_policy_assignments (
  id INTEGER PRIMARY KEY,
  employee_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE RESTRICT,
  policy_id INTEGER NOT NULL REFERENCES leave_policies(id) ON DELETE RESTRICT,
  from_date TEXT NOT NULL,
  to_date TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'Submitted' CHECK (status IN ('Submitted','Cancelled')),
  created_at TEXT NOT NULL,
  CHECK (from_date <= to_date)
);

CREATE TABLE leave_allocations (
  id INTEGER PRIMARY KEY,
  employee_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE RESTRICT,
  leave_type_id INTEGER NOT NULL REFERENCES leave_types(id) ON DELETE RESTRICT,
  from_date TEXT NOT NULL,
  to_date TEXT NOT NULL,
  new_leaves REAL NOT NULL CHECK (new_leaves > 0),
  policy_assignment_id INTEGER REFERENCES leave_policy_assignments(id) ON DELETE RESTRICT,
  status TEXT NOT NULL DEFAULT 'Submitted' CHECK (status IN ('Submitted','Cancelled')),
  created_at TEXT NOT NULL,
  CHECK (from_date <= to_date)
);

CREATE TABLE leave_applications (
  id INTEGER PRIMARY KEY,
  employee_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE RESTRICT,
  leave_type_id INTEGER NOT NULL REFERENCES leave_types(id) ON DELETE RESTRICT,
  from_date TEXT NOT NULL,
  to_date TEXT NOT NULL,
  half_day INTEGER NOT NULL DEFAULT 0,
  half_day_date TEXT,
  total_days REAL NOT NULL CHECK (total_days > 0),
  reason TEXT NOT NULL DEFAULT '',
  approver_id INTEGER REFERENCES employees(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'Open' CHECK (status IN ('Open','Approved','Rejected','Cancelled')),
  posting_date TEXT NOT NULL,
  decided_by INTEGER REFERENCES employees(id) ON DELETE SET NULL,
  decided_at TEXT,
  decision_note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK (from_date <= to_date)
);
CREATE INDEX idx_leave_app_employee ON leave_applications(employee_id, status);

CREATE TABLE leave_block_list (
  id INTEGER PRIMARY KEY,
  from_date TEXT NOT NULL,
  to_date TEXT NOT NULL,
  department_id INTEGER REFERENCES departments(id) ON DELETE CASCADE,
  reason TEXT NOT NULL DEFAULT '',
  CHECK (from_date <= to_date)
);

CREATE TABLE leave_ledger (
  id INTEGER PRIMARY KEY,
  employee_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE RESTRICT,
  leave_type_id INTEGER NOT NULL REFERENCES leave_types(id) ON DELETE RESTRICT,
  from_date TEXT NOT NULL,
  to_date TEXT NOT NULL,
  leaves REAL NOT NULL,
  transaction_type TEXT NOT NULL CHECK (transaction_type IN
    ('allocation','allocation_reversal','carry_forward','expiry','adjustment','encashment','application','application_reversal')),
  source_type TEXT NOT NULL DEFAULT '',
  source_id INTEGER,
  is_expired INTEGER NOT NULL DEFAULT 0,
  remarks TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE INDEX idx_ledger_balance ON leave_ledger(employee_id, leave_type_id);

CREATE TABLE attendance (
  id INTEGER PRIMARY KEY,
  employee_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE RESTRICT,
  att_date TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('Present','Absent','On Leave','Half Day','Work From Home')),
  remaining_half_status TEXT CHECK (remaining_half_status IN ('Present','Absent','On Leave','Work From Home')),
  leave_type_id INTEGER REFERENCES leave_types(id) ON DELETE SET NULL,
  leave_application_id INTEGER REFERENCES leave_applications(id) ON DELETE SET NULL,
  prev_status TEXT,
  prev_remaining_status TEXT,
  prev_source TEXT,
  in_time TEXT,
  out_time TEXT,
  working_hours REAL NOT NULL DEFAULT 0,
  late_entry INTEGER NOT NULL DEFAULT 0,
  early_exit INTEGER NOT NULL DEFAULT 0,
  notes TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL DEFAULT 'Manual' CHECK (source IN ('Manual','Tool','Auto Check-in','Leave','Attendance Request')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (employee_id, att_date)
);
CREATE INDEX idx_attendance_date ON attendance(att_date);

CREATE TABLE employee_recurring_offs (
  id INTEGER PRIMARY KEY,
  employee_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('weekly', 'interval', 'nth')),
  weekday INTEGER NOT NULL CHECK (weekday BETWEEN 0 AND 6),
  interval_weeks INTEGER NOT NULL DEFAULT 1 CHECK (interval_weeks BETWEEN 1 AND 12),
  anchor_date TEXT,
  nth INTEGER,
  valid_from TEXT,
  valid_until TEXT,
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_employee_recurring_offs_employee ON employee_recurring_offs(employee_id);
CREATE TABLE audit_log (
  id INTEGER PRIMARY KEY,
  entity TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  action TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '{}',
  at TEXT NOT NULL
);
CREATE INDEX idx_audit_entity ON audit_log(entity, entity_id);

CREATE TABLE notifications (
  id INTEGER PRIMARY KEY,
  employee_id INTEGER REFERENCES employees(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  link TEXT NOT NULL DEFAULT '',
  is_read INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE email_outbox (
  id INTEGER PRIMARY KEY,
  employee_id INTEGER REFERENCES employees(id) ON DELETE SET NULL,
  to_address TEXT NOT NULL DEFAULT '',
  subject TEXT NOT NULL,
  body TEXT NOT NULL,
  template TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL CHECK (status IN ('Queued','No address')),
  created_at TEXT NOT NULL
);

INSERT INTO settings (key, value) VALUES
  ('company_name', 'My Company'),
  ('timezone', 'Europe/Amsterdam'),
  ('weekly_off', '[0,6]'),
  ('leave_year_start', '01-01'),
  ('language', 'en'),
  ('theme', 'light'),
  ('accent', '#2563eb'),
  ('density', 'comfortable'),
  ('employee_series_prefix', 'EMP-'),
  ('employee_series_next', '1'),
  ('attendance_backdated_days', '31'),
  ('attendance_tracking_start', ''),
  ('attendance_future_allowed', '0'),
  ('leave_prohibit_self_approval', '1'),
  ('leave_backdated_days', ''),
  ('leave_approver_required', '1');
`,
// v2: marital status, restricted leave types and married policy amounts, plus the ten
// attendance codes. Attendance is rebuilt because SQLite cannot alter a CHECK constraint;
// old status names in existing rows are converted to codes (Present→P, Absent→A,
// Half Day→HA, Work From Home→FP, On Leave→LV / HP for a leave half-day record).
`
ALTER TABLE employees ADD COLUMN marital_status TEXT NOT NULL DEFAULT ''
  CHECK (marital_status IN ('', 'Single', 'Married'));
ALTER TABLE leave_types ADD COLUMN marital_eligibility TEXT NOT NULL DEFAULT 'Any'
  CHECK (marital_eligibility IN ('Any', 'Single', 'Married'));
ALTER TABLE leave_policy_rows ADD COLUMN annual_allocation_married REAL
  CHECK (annual_allocation_married IS NULL OR annual_allocation_married >= 0);

CREATE TABLE attendance_new (
  id INTEGER PRIMARY KEY,
  employee_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE RESTRICT,
  att_date TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('P','L','A','FP','HA','HP','LV','S','TA','TC')),
  remaining_half_status TEXT CHECK (remaining_half_status IN ('P','L','A','FP','HA','HP','LV','S','TA','TC')),
  leave_type_id INTEGER REFERENCES leave_types(id) ON DELETE SET NULL,
  leave_application_id INTEGER REFERENCES leave_applications(id) ON DELETE SET NULL,
  prev_status TEXT CHECK (prev_status IN ('P','L','A','FP','HA','HP','LV','S','TA','TC')),
  prev_remaining_status TEXT,
  prev_source TEXT,
  in_time TEXT,
  out_time TEXT,
  working_hours REAL NOT NULL DEFAULT 0,
  late_entry INTEGER NOT NULL DEFAULT 0,
  early_exit INTEGER NOT NULL DEFAULT 0,
  notes TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL DEFAULT 'Manual' CHECK (source IN ('Manual','Tool','Auto Check-in','Leave','Attendance Request')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (employee_id, att_date)
);
INSERT INTO attendance_new (id, employee_id, att_date, status, remaining_half_status, leave_type_id, leave_application_id,
    prev_status, prev_remaining_status, prev_source, in_time, out_time, working_hours, late_entry, early_exit,
    notes, source, created_at, updated_at)
SELECT id, employee_id, att_date,
  CASE status
    WHEN 'Present' THEN 'P'
    WHEN 'Absent' THEN 'A'
    WHEN 'Half Day' THEN CASE WHEN leave_application_id IS NOT NULL THEN 'HP' ELSE 'HA' END
    WHEN 'Work From Home' THEN 'FP'
    WHEN 'On Leave' THEN 'LV'
    ELSE status END,
  CASE remaining_half_status
    WHEN 'Present' THEN 'P'
    WHEN 'Absent' THEN 'A'
    WHEN 'Work From Home' THEN 'FP'
    WHEN 'On Leave' THEN 'LV'
    ELSE remaining_half_status END,
  leave_type_id, leave_application_id,
  CASE prev_status
    WHEN 'Present' THEN 'P'
    WHEN 'Absent' THEN 'A'
    WHEN 'Half Day' THEN 'HA'
    WHEN 'Work From Home' THEN 'FP'
    WHEN 'On Leave' THEN 'LV'
    ELSE prev_status END,
  CASE prev_remaining_status
    WHEN 'Present' THEN 'P'
    WHEN 'Absent' THEN 'A'
    WHEN 'Work From Home' THEN 'FP'
    WHEN 'On Leave' THEN 'LV'
    ELSE prev_remaining_status END,
  prev_source, in_time, out_time, working_hours, late_entry, early_exit,
  notes, source, created_at, updated_at
FROM attendance;
DROP TABLE attendance;
ALTER TABLE attendance_new RENAME TO attendance;
CREATE INDEX idx_attendance_date ON attendance(att_date);
`,
// v3: a leave type's audience, structured explicitly. A type may be assigned to specific
// employees and/or departments (join tables, so referential integrity is enforced by the
// database) in addition to the marital-status eligibility added in v2. An empty list means
// "no restriction on that dimension"; restrictions that are set must all be met.
`
CREATE TABLE leave_type_employees (
  leave_type_id INTEGER NOT NULL REFERENCES leave_types(id) ON DELETE CASCADE,
  employee_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  PRIMARY KEY (leave_type_id, employee_id)
);
CREATE INDEX idx_leave_type_employees_employee ON leave_type_employees(employee_id);
CREATE TABLE leave_type_departments (
  leave_type_id INTEGER NOT NULL REFERENCES leave_types(id) ON DELETE CASCADE,
  department_id INTEGER NOT NULL REFERENCES departments(id) ON DELETE CASCADE,
  PRIMARY KEY (leave_type_id, department_id)
);
CREATE INDEX idx_leave_type_departments_department ON leave_type_departments(department_id);
`,
// v4: holidays are removed from the application entirely. Existing databases lose the
// holiday tables and the holiday-related columns; fresh databases never get them (the v1
// definitions above no longer include them), so every step is conditional.
(db) => {
  const hasColumn = (table, column) =>
    db.prepare(`PRAGMA table_info(${table})`).all().some((r) => r.name === column);
  if (hasColumn('employees', 'holiday_list_id')) db.exec('ALTER TABLE employees DROP COLUMN holiday_list_id');
  if (hasColumn('leave_types', 'include_holidays')) db.exec('ALTER TABLE leave_types DROP COLUMN include_holidays');
  db.exec('DROP TABLE IF EXISTS holidays');
  db.exec('DROP TABLE IF EXISTS holiday_lists');
},
// v5: branches and job titles/designations are removed from the application entirely.
// Existing databases lose the employee branch/designation columns and both master
// tables (all other data is kept); fresh databases never get them (the v1 definitions
// above no longer include them), so every step is conditional. An employee's primary
// identifier is now the Title (اللقب); first/middle/last/family names form the full name.
(db) => {
  const hasColumn = (table, column) =>
    db.prepare(`PRAGMA table_info(${table})`).all().some((r) => r.name === column);
  if (hasColumn('employees', 'branch_id')) db.exec('ALTER TABLE employees DROP COLUMN branch_id');
  if (hasColumn('employees', 'designation_id')) db.exec('ALTER TABLE employees DROP COLUMN designation_id');
  db.exec('DROP TABLE IF EXISTS branches');
  db.exec('DROP TABLE IF EXISTS designations');
},
// v6: per-employee recurring day-off rules (weekly days, every-N-weeks series and
// monthly nth-weekday patterns). Fresh databases already have the table from v1.
`
CREATE TABLE IF NOT EXISTS employee_recurring_offs (
  id INTEGER PRIMARY KEY,
  employee_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('weekly', 'interval', 'nth')),
  weekday INTEGER NOT NULL CHECK (weekday BETWEEN 0 AND 6),
  interval_weeks INTEGER NOT NULL DEFAULT 1 CHECK (interval_weeks BETWEEN 1 AND 12),
  anchor_date TEXT,
  nth INTEGER,
  valid_from TEXT,
  valid_until TEXT,
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_employee_recurring_offs_employee ON employee_recurring_offs(employee_id);
`,
// v7: per-employee leave setup — entitlement rules (annual days per leave type with
// accrual mode and carry-over cap), recurring planned-leave patterns (yearly ranges,
// yearly nth-weekday, every-N-months), and compensatory credits earned by working on
// scheduled leave / planned-leave / recurring day-off dates. Leave applications gain
// an optional link to the comp credit that funds them.
(db) => {
  const hasColumn = (table, column) =>
    db.prepare(`PRAGMA table_info(${table})`).all().some((r) => r.name === column);
  db.exec(`
CREATE TABLE IF NOT EXISTS employee_leave_entitlements (
  id INTEGER PRIMARY KEY,
  employee_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  leave_type_id INTEGER NOT NULL REFERENCES leave_types(id) ON DELETE CASCADE,
  days_per_year REAL NOT NULL CHECK (days_per_year >= 0),
  accrual_mode TEXT NOT NULL DEFAULT 'upfront' CHECK (accrual_mode IN ('upfront', 'monthly')),
  carryover_days REAL NOT NULL DEFAULT 0 CHECK (carryover_days >= 0),
  valid_from TEXT,
  valid_until TEXT,
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (employee_id, leave_type_id)
);
CREATE INDEX IF NOT EXISTS idx_emp_leave_entitlements_employee ON employee_leave_entitlements(employee_id);
CREATE TABLE IF NOT EXISTS employee_leave_patterns (
  id INTEGER PRIMARY KEY,
  employee_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  leave_type_id INTEGER NOT NULL REFERENCES leave_types(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('yearly_range', 'nth_yearly', 'every_months')),
  month INTEGER,
  start_day INTEGER,
  nth INTEGER,
  weekday INTEGER,
  duration_days INTEGER NOT NULL DEFAULT 1 CHECK (duration_days BETWEEN 1 AND 30),
  interval_months INTEGER,
  anchor_date TEXT,
  valid_from TEXT,
  valid_until TEXT,
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_emp_leave_patterns_employee ON employee_leave_patterns(employee_id);
CREATE TABLE IF NOT EXISTS employee_comp_credits (
  id INTEGER PRIMARY KEY,
  employee_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  earned_date TEXT NOT NULL,
  days REAL NOT NULL CHECK (days > 0),
  source TEXT NOT NULL CHECK (source IN ('on_leave', 'on_planned', 'on_dayoff')),
  leave_type_id INTEGER REFERENCES leave_types(id) ON DELETE SET NULL,
  application_id INTEGER REFERENCES leave_applications(id) ON DELETE SET NULL,
  note TEXT NOT NULL DEFAULT '',
  used_application_id INTEGER REFERENCES leave_applications(id) ON DELETE SET NULL,
  used_at TEXT,
  created_at TEXT NOT NULL,
  UNIQUE (employee_id, earned_date)
);
CREATE INDEX IF NOT EXISTS idx_emp_comp_credits_employee ON employee_comp_credits(employee_id);
`);
  if (!hasColumn('employee_leave_patterns', 'anchor_date')) {
    db.exec('ALTER TABLE employee_leave_patterns ADD COLUMN anchor_date TEXT');
  }
  if (!hasColumn('leave_applications', 'comp_credit_id')) {
    db.exec('ALTER TABLE leave_applications ADD COLUMN comp_credit_id INTEGER REFERENCES employee_comp_credits(id) ON DELETE SET NULL');
  }
},
// v8: user accounts and sessions for sign-in/roles (audit A-01), and compensatory
// credits learn partial consumption: used_days tracks how much of a credit has been
// spent (A-14) and source_attendance_id links a credit back to the attendance record
// that earned it so it can be revoked when that record is deleted/changed (A-13).
// Existing credits keep their consumed state, corrected to charge only the days the
// funding application actually used (a half-day approval no longer burns a whole day).
(db) => {
  const hasColumn = (table, column) =>
    db.prepare(`PRAGMA table_info(${table})`).all().some((r) => r.name === column);
  db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY,
  username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'viewer' CHECK (role IN ('admin', 'manager', 'viewer')),
  employee_id INTEGER REFERENCES employees(id) ON DELETE SET NULL,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
`);
  if (!hasColumn('employee_comp_credits', 'used_days')) {
    db.exec('ALTER TABLE employee_comp_credits ADD COLUMN used_days REAL NOT NULL DEFAULT 0 CHECK (used_days >= 0)');
  }
  if (!hasColumn('employee_comp_credits', 'source_attendance_id')) {
    db.exec('ALTER TABLE employee_comp_credits ADD COLUMN source_attendance_id INTEGER REFERENCES attendance(id) ON DELETE SET NULL');
  }
  db.exec(`
UPDATE employee_comp_credits SET used_days = days WHERE used_application_id IS NOT NULL;
UPDATE employee_comp_credits
   SET used_days = MIN(days, COALESCE((SELECT total_days FROM leave_applications WHERE id = used_application_id AND status = 'Approved'), days))
 WHERE used_application_id IS NOT NULL;
UPDATE employee_comp_credits
   SET source_attendance_id = (SELECT id FROM attendance WHERE attendance.employee_id = employee_comp_credits.employee_id AND attendance.att_date = employee_comp_credits.earned_date)
 WHERE source_attendance_id IS NULL;
`);
},
];
