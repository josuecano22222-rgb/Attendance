// Shared helpers: transactions (nesting-safe), settings, audit trail, notifications, outbound email queue.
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

export function getAllSettings(db) {
  return Object.fromEntries(db.prepare('SELECT key, value FROM settings').all().map((r) => [r.key, r.value]));
}

export function setSetting(db, key, value) {
  db.prepare(
    `INSERT INTO settings (key, value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')`,
  ).run(key, String(value));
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
