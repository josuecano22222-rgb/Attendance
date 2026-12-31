import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createContext } from './app.js';
import { buildRoutes, dispatch } from './http/routes.js';
import { AppError } from './core/errors.js';
import { hasUsers, userForSession, bootstrapAdmin } from './services/auth.js';
import { saveAutoBackup } from './services/backup.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(here, '..');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.json': 'application/json', '.png': 'image/png' };
const TOKEN_COOKIE = 'attendance_token';
const SESSION_COOKIE = 'attendance_session';
const WRITE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/**
 * Local-API guard (audit D01): only expected Host values are served, a foreign
 * Origin is rejected, writes must be application/json and carry the per-launch
 * token (issued as a readable cookie on the app page / meta response, echoed by
 * the UI as X-Attendance-Token). This stops other web pages — and DNS-rebinding
 * hosts — from calling privileged endpoints such as the database erase.
 */
function allowedHostnames(extra = []) {
  const fromEnv = String(process.env.ATTEND_ALLOWED_HOSTS ?? '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
  return new Set(['localhost', '127.0.0.1', '::1', 'localhost.localdomain', ...fromEnv, ...extra.map((s) => String(s).toLowerCase())]);
}

function isAllowedHost(hostname, allowed) {
  const h = String(hostname ?? '').toLowerCase().replace(/^\[|\]$/g, '');
  if (!h) return false;
  if (allowed.has(h)) return true;
  // A-32: preview proxy hostnames are NOT implicitly trusted anymore. The sandbox
  // preview (and similar) must opt in explicitly with ATTEND_ALLOW_PREVIEW_HOSTS=1.
  if (process.env.ATTEND_ALLOW_PREVIEW_HOSTS === '1' && h.endsWith('.e2b.app')) return true;
  for (const pat of allowed) {
    if (pat.startsWith('*.') && h.endsWith(pat.slice(1))) return true;
  }
  return false;
}

function cookieValue(req, name) {
  const raw = req.headers.cookie ?? '';
  for (const part of raw.split(';')) {
    const [k, ...rest] = part.trim().split('=');
    if (k === name) return decodeURIComponent(rest.join('='));
  }
  return null;
}

function guardRequest(req, token, allowed) {
  const hostHeader = req.headers.host ?? '';
  let hostname = '';
  try { hostname = new URL(`http://${hostHeader}`).hostname; } catch { hostname = ''; }
  if (!isAllowedHost(hostname, allowed)) {
    throw new AppError('FORBIDDEN', 'Unrecognized host', 403);
  }
  const origin = req.headers.origin;
  if (origin) {
    if (origin === 'null') throw new AppError('FORBIDDEN', 'Foreign origin', 403);
    let originHost = '';
    try { originHost = new URL(origin).host; } catch { originHost = ''; }
    if (!originHost || originHost.toLowerCase() !== String(hostHeader).toLowerCase()) {
      throw new AppError('FORBIDDEN', 'Foreign origin', 403);
    }
  }
  if (WRITE_METHODS.has(req.method)) {
    const presented = req.headers['x-attendance-token'] ?? cookieValue(req, TOKEN_COOKIE);
    if (!presented || presented !== token) {
      throw new AppError('FORBIDDEN', 'Missing or invalid security token', 403);
    }
    if (req.method !== 'DELETE') {
      const ct = String(req.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();
      if (ct !== 'application/json') {
        throw new AppError('FORBIDDEN', 'Request writes require application/json', 403);
      }
    }
  }
}

function setTokenCookie(res, token) {
  res.setHeader('Set-Cookie', `${TOKEN_COOKIE}=${token}; Path=/; SameSite=Strict; Max-Age=86400`);
}

function roleViolation(method, pathname, role) {
  const adminOnly =
    pathname.startsWith('/api/users') ||
    (pathname === '/api/settings/backup' && method === 'GET') ||
    (pathname === '/api/settings' && method === 'PUT') ||
    (pathname === '/api/settings/restore' && method === 'POST') ||
    (pathname === '/api/settings/reset-database' && method === 'POST') ||
    (pathname === '/api/reports/year-end-carryover' && method === 'POST');
  if (adminOnly) return role === 'admin' ? null : 'This action requires an administrator';
  if (WRITE_METHODS.has(method) && role === 'viewer') return 'Viewers cannot make changes';
  return null;
}

export function createServer({ dbFile = process.env.ATTEND_DB ?? path.join(ROOT, 'data', 'attendance.sqlite'), allowedHosts = [], requireAuth = false, backupDir } = {}) {
  const ctx = createContext(dbFile);
  ctx.dbFile = dbFile;
  ctx.requireAuth = requireAuth;
  ctx.backupDir = backupDir ?? (dbFile !== ':memory:' ? path.join(path.dirname(dbFile), 'backups') : undefined);
  try { bootstrapAdmin(ctx.db); } catch (e) { console.warn('[auth] Admin bootstrap from environment skipped:', e.message); }
  if (process.env.ATTEND_AUTO_BACKUP === '1' && dbFile !== ':memory:') {
    try { console.log(`[backup] Startup backup saved: ${saveAutoBackup(ctx.db, ctx.backupDir, 'startup')}`); }
    catch (e) { console.warn('[backup] Startup backup skipped:', e.message); }
  }
  const routes = buildRoutes(ctx);
  const publicDir = path.join(ROOT, 'public');
  const attendanceToken = randomBytes(32).toString('hex');
  ctx.attendanceToken = attendanceToken;
  const allowed = allowedHostnames(allowedHosts);

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://localhost');
      guardRequest(req, attendanceToken, allowed);
      if (url.pathname.startsWith('/api/')) {
        if (req.method === 'GET') setTokenCookie(res, attendanceToken);
        const body = await readBody(req, url.pathname === '/api/settings/restore' ? 25_000_000 : url.pathname.startsWith('/api/import/') ? 15_000_000 : 1_000_000);
        const query = Object.fromEntries(url.searchParams.entries());
        // A-01: sign-in and roles. Auth is required when the deployment asks for it
        // (web server / desktop pass requireAuth) or once any user account exists.
        // /api/auth/* stays reachable for sign-in, setup and logout; the per-launch
        // CSRF token guard above still applies to every write.
        const sessionToken = cookieValue(req, SESSION_COOKIE);
        const sessionUser = userForSession(ctx.db, sessionToken);
        const isAuthPath = url.pathname.startsWith('/api/auth/');
        if ((requireAuth || hasUsers(ctx.db)) && !isAuthPath && !sessionUser) {
          return sendJson(res, 401, { error: { code: 'UNAUTHORIZED', message: 'Sign in required' } });
        }
        if (sessionUser && !isAuthPath) {
          const violation = roleViolation(req.method, url.pathname, sessionUser.role);
          if (violation) return sendJson(res, 403, { error: { code: 'FORBIDDEN', message: violation } });
        }
        const result = await dispatch(routes, req.method, url.pathname, query, body, sessionUser, sessionToken);
        if (result?.sessionCookie) {
          res.setHeader('Set-Cookie', `${SESSION_COOKIE}=${result.sessionCookie}; Path=/; HttpOnly; SameSite=Strict; Max-Age=604800`);
        }
        if (result?.clearSession) {
          res.setHeader('Set-Cookie', `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0`);
        }
        if (result === undefined) return sendJson(res, 404, { error: { code: 'NOT_FOUND', message: 'No such endpoint' } });
        if (result && result.file) {
          res.writeHead(200, { 'Content-Type': result.contentType, 'Content-Disposition': `attachment; filename="${result.filename}"` });
          return res.end(result.body);
        }
        if (result && result.csv) {
          res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="${result.filename}"` });
          return res.end(result.body);
        }
        return sendJson(res, 200, result ?? { ok: true });
      }
      if (req.method !== 'GET') return sendJson(res, 405, { error: { code: 'METHOD', message: 'Method not allowed' } });
      return serveStatic(publicDir, url.pathname, res, attendanceToken);
    } catch (e) {
      if (e instanceof AppError) {
        return sendJson(res, e.status, { error: { code: e.code, message: e.message, details: e.details ?? null } });
      }
      if (e instanceof SyntaxError) return sendJson(res, 400, { error: { code: 'BAD_JSON', message: 'Request body is not valid JSON' } });
      if (e.code === 'PAYLOAD_TOO_LARGE') return sendJson(res, 413, { error: { code: 'TOO_LARGE', message: 'Request is too large' } });
      console.error(e);
      return sendJson(res, 500, { error: { code: 'INTERNAL', message: 'Something went wrong. Check the server log.' } });
    }
  });
  server.on('close', () => ctx.db.close());
  return { server, ctx, attendanceToken };
}

function readBody(req, maxBytes = 1_000_000) {
  return new Promise((resolve, reject) => {
    if (req.method === 'GET' || req.method === 'DELETE') return resolve({});
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > maxBytes) {
        const err = new Error('too large');
        err.code = 'PAYLOAD_TOO_LARGE';
        reject(err);
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8');
      if (!text) return resolve({});
      let parsed;
      try { parsed = JSON.parse(text); } catch (e) { return reject(e); }
      if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return reject(new AppError('BAD_BODY', 'Request body must be a JSON object', 400));
      }
      resolve(parsed);
    });
    req.on('error', reject);
  });
}

function sendJson(res, status, data) {
  if (!res.headersSent) res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(data));
}

function serveStatic(dir, pathname, res, token) {
  let rel;
  try { rel = pathname === '/' ? 'index.html' : decodeURIComponent(pathname.slice(1)); }
  catch { res.writeHead(400, { 'Content-Type': 'text/plain' }); return res.end('Bad request'); }
  const file = path.resolve(dir, rel);
  if (!file.startsWith(dir + path.sep) && file !== dir) {
    res.writeHead(403);
    return res.end('Forbidden');
  }
  if (rel === 'index.html' && token) setTokenCookie(res, token);
  fs.readFile(file, (err, data) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      return res.end('Not found');
    }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] ?? 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(data);
  });
}

// Run directly: node src/server.js
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT ?? 4000);
  const { server } = createServer({ requireAuth: true });
  const host = process.env.HOST ?? '127.0.0.1';
  server.listen(port, host, () => {
    console.log(`Attendance & Absence running at http://localhost:${port}  (bound to ${host})`);
  });
}
