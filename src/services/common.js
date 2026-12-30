// Shared helpers: transactions (nesting-safe), settings, audit trail, notifications, outbound email queue.
import { bad } from '../core/errors.js';

const depth = new WeakMap();

/** Runs fn in one transaction. Nested calls join the outer transaction. */
export function transaction(db, fn) {
  const d = depth.get(db) ?? 0;
  if (d > 0) return fn();
  depth.set(db, 1);
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  } finally {
    depth.set(db, 0);
  }
}

export function getSetting(db, key) {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
  return row ? row.value : null;
}

export function trackingStart(db) {
  const v = getSetting(db, 'attendance_tracking_start');
  return v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null;
}

export function getAllSettings(db) {
  return Object.fromEntries(db.prepare('SELECT key, value FROM settings').all().map((r) => [r.key, r.value]));
}

export function setSetting(db, key, value) {
  db.prepare(
    `INSERT INTO settings (key, value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')`,
  ).run(key, String(value));
}

// Factory settings, mirroring the initial rows inserted by the v1 schema (src/core/schema.js).
// Restored after a database reset so the app starts exactly like a fresh installation.
const DEFAULT_SETTINGS = {
  company_name: 'My Company',
  timezone: 'Europe/Amsterdam',
  weekly_off: '[0,6]',
  leave_year_start: '01-01',
  language: 'en',
  theme: 'light',
  accent: '#2563eb',
  density: 'comfortable',
  employee_series_prefix: 'EMP-',
  employee_series_next: '1',
  attendance_backdated_days: '31',
  attendance_tracking_start: '',
  attendance_future_allowed: '0',
  leave_prohibit_self_approval: '1',
  leave_backdated_days: '',
  leave_approver_required: '1',
};

/**
 * Erases ALL data from the database: every row in every application table
 * (employees, attendance, leave, policies, notifications, audit
 * log, outbox, …), ID sequences restart at 1, and factory settings are
 * restored. The schema itself is untouched, so the database is immediately
 * usable again (including loading demo data). This is irreversible.
 *
 * Guarded: the caller must pass confirmation === 'DELETE' exactly.
 */
export function resetDatabase(db, confirmation) {
  if (confirmation !== 'DELETE') {
    throw bad('Erasing the database requires confirmation: type DELETE');
  }
  const tables = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
    .all()
    .map((r) => r.name);
  const hasSequence = db
    .prepare("SELECT 1 AS one FROM sqlite_master WHERE type = 'table' AND name = 'sqlite_sequence'")
    .get();
  db.exec('PRAGMA foreign_keys = OFF');
  try {
    transaction(db, () => {
      for (const name of tables) {
        db.exec(`DELETE FROM "${name.replaceAll('"', '""')}"`);
      }
      if (hasSequence) db.exec('DELETE FROM sqlite_sequence');
      for (const [key, value] of Object.entries(DEFAULT_SETTINGS)) {
        setSetting(db, key, value);
      }
    });
  } finally {
    db.exec('PRAGMA foreign_keys = ON');
  }
  db.exec('VACUUM');
  return { ok: true, tables: tables.length };
}

export function audit(db, entity, entityId, action, detail = {}) {
  db.prepare('INSERT INTO audit_log (entity, entity_id, action, detail, at) VALUES (?, ?, ?, ?, ?)').run(
    entity,
    String(entityId),
    action,
    JSON.stringify(detail),
    new Date().toISOString(),
  );
}

export function notify(db, { employeeId = null, title, body = '', link = '' }) {
  db.prepare('INSERT INTO notifications (employee_id, title, body, link, created_at) VALUES (?, ?, ?, ?, ?)').run(
    employeeId,
    title,
    body,
    link,
    new Date().toISOString(),
  );
}

/** Queues an email. SMTP delivery is not wired yet; messages are stored in email_outbox. */
export function queueEmail(db, { employeeId, subject, body, template }) {
  const emp = employeeId ? db.prepare('SELECT email FROM employees WHERE id = ?').get(employeeId) : null;
  const address = emp?.email ?? '';
  const status = address ? 'Queued' : 'No address';
  db.prepare(
    'INSERT INTO email_outbox (employee_id, to_address, subject, body, template, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
  ).run(employeeId ?? null, address, subject, body, template, status, new Date().toISOString());
  return status;
}
