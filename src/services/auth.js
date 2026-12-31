// User accounts, sign-in sessions and roles (audit A-01).
// Passwords are hashed with scrypt; sessions are random tokens stored hashed.
// Roles: admin (everything incl. users, backup download/restore, reset, settings),
// manager (day-to-day operations incl. leave decisions, but no database download
// or user management), viewer (read-only). A user may be linked to an employee
// record — leave decisions then derive the approver from the signed-in session
// instead of trusting a caller-supplied approver id.
import { randomBytes, scryptSync, timingSafeEqual, createHash } from 'node:crypto';
import { transaction, audit } from './common.js';
import { bad, conflict, notFound } from '../core/errors.js';

export const ROLES = ['admin', 'manager', 'viewer'];
const SESSION_MS = 7 * 24 * 60 * 60 * 1000;

const sha256 = (v) => createHash('sha256').update(String(v)).digest('hex');

function hashPassword(password) {
  const salt = randomBytes(16).toString('hex');
  return `scrypt:${salt}:${scryptSync(String(password), salt, 64).toString('hex')}`;
}

function verifyPassword(password, stored) {
  try {
    const [scheme, salt, hash] = String(stored).split(':');
    if (scheme !== 'scrypt' || !salt || !hash) return false;
    const candidate = scryptSync(String(password), salt, 64);
    const expected = Buffer.from(hash, 'hex');
    return candidate.length === expected.length && timingSafeEqual(candidate, expected);
  } catch {
    return false;
  }
}

export function publicUser(row) {
  if (!row) return null;
  return {
    id: row.id,
    username: row.username,
    role: row.role,
    employeeId: row.employee_id ?? null,
    active: !!row.is_active,
  };
}

export function countUsers(db) {
  return db.prepare('SELECT COUNT(*) AS n FROM users').get().n;
}

export function hasUsers(db) {
  return countUsers(db) > 0;
}

function validEmployeeId(db, employeeId) {
  if (employeeId === null || employeeId === undefined || employeeId === '') return null;
  const n = Number(employeeId);
  if (!Number.isInteger(n) || n <= 0 || !db.prepare('SELECT 1 FROM employees WHERE id = ?').get(n)) {
    throw bad('Linked employee not found');
  }
  return n;
}

export function createUser(db, { username, password, role = 'viewer', employeeId = null } = {}) {
  const name = String(username ?? '').trim();
  if (!/^[A-Za-z0-9_.-]{3,40}$/.test(name)) throw bad('Username must be 3–40 letters, numbers, dots, underscores or hyphens');
  if (String(password ?? '').length < 8) throw bad('Password must be at least 8 characters');
  if (!ROLES.includes(role)) throw bad('Role must be admin, manager or viewer');
  const empId = validEmployeeId(db, employeeId);
  if (db.prepare('SELECT 1 FROM users WHERE username = ?').get(name)) throw conflict('Username already exists');
  const now = new Date().toISOString();
  const r = db.prepare(
    'INSERT INTO users (username, password_hash, role, employee_id, is_active, created_at, updated_at) VALUES (?, ?, ?, ?, 1, ?, ?)',
  ).run(name, hashPassword(password), role, empId, now, now);
  const id = Number(r.lastInsertRowid);
  audit(db, 'user', id, 'create', { username: name, role });
  return publicUser(db.prepare('SELECT * FROM users WHERE id = ?').get(id));
}

export function listUsers(db) {
  return db.prepare('SELECT * FROM users ORDER BY username').all().map(publicUser);
}

export function updateUser(db, id, raw = {}) {
  return transaction(db, () => {
    const cur = db.prepare('SELECT * FROM users WHERE id = ?').get(Number(id));
    if (!cur) throw notFound('User not found');
    const role = raw.role !== undefined ? raw.role : cur.role;
    if (!ROLES.includes(role)) throw bad('Role must be admin, manager or viewer');
    const active = raw.active !== undefined ? (raw.active ? 1 : 0) : cur.is_active;
    const employeeId = Object.hasOwn(raw, 'employeeId') ? validEmployeeId(db, raw.employeeId) : cur.employee_id;
    const demoting = cur.role === 'admin' && cur.is_active && (role !== 'admin' || !active);
    if (demoting) {
      const others = db.prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND is_active = 1 AND id <> ?").get(cur.id).n;
      if (!others) throw bad('Cannot demote or deactivate the last admin account');
    }
    let passwordHash = cur.password_hash;
    if (raw.password != null && String(raw.password) !== '') {
      if (String(raw.password).length < 8) throw bad('Password must be at least 8 characters');
      passwordHash = hashPassword(raw.password);
    }
    db.prepare('UPDATE users SET role = ?, employee_id = ?, is_active = ?, password_hash = ?, updated_at = ? WHERE id = ?')
      .run(role, employeeId, active, passwordHash, new Date().toISOString(), cur.id);
    if (!active) db.prepare('DELETE FROM sessions WHERE user_id = ?').run(cur.id);
    audit(db, 'user', cur.id, 'update', { username: cur.username, role, active: !!active });
    return publicUser(db.prepare('SELECT * FROM users WHERE id = ?').get(cur.id));
  });
}

/** Returns the user row on valid credentials, else null. Inactive users cannot sign in. */
export function authenticate(db, username, password) {
  const row = db.prepare('SELECT * FROM users WHERE username = ?').get(String(username ?? '').trim());
  if (!row || !row.is_active) return null;
  return verifyPassword(password, row.password_hash) ? row : null;
}

export function createSession(db, userId) {
  const token = randomBytes(32).toString('hex');
  const now = new Date();
  const expires = new Date(now.getTime() + SESSION_MS);
  db.prepare('INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)')
    .run(sha256(token), userId, now.toISOString(), expires.toISOString());
  return token;
}

export function userForSession(db, token) {
  if (!token) return null;
  const hash = sha256(token);
  const row = db.prepare(
    'SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?',
  ).get(hash);
  if (!row) return null;
  const session = db.prepare('SELECT expires_at FROM sessions WHERE token_hash = ?').get(hash);
  if (!session || session.expires_at < new Date().toISOString()) {
    db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(hash);
    return null;
  }
  return row.is_active ? publicUser(row) : null;
}

export function destroySession(db, token) {
  if (token) db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(sha256(token));
}

/** Bootstraps an admin from ATTEND_ADMIN_PASSWORD when the database has no users yet,
 *  so unattended/network deployments never race a first-visitor setup. */
export function bootstrapAdmin(db) {
  if (hasUsers(db)) return null;
  const password = process.env.ATTEND_ADMIN_PASSWORD;
  if (!password) return null;
  return createUser(db, { username: process.env.ATTEND_ADMIN_USER || 'admin', password, role: 'admin' });
}
