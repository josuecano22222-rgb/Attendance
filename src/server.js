import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createContext } from './app.js';
import { buildRoutes, dispatch } from './http/routes.js';
import { AppError } from './core/errors.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(here, '..');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.json': 'application/json', '.png': 'image/png' };

export function createServer({ dbFile = process.env.ATTEND_DB ?? path.join(ROOT, 'data', 'attendance.sqlite') } = {}) {
  const ctx = createContext(dbFile);
  const routes = buildRoutes(ctx);
  const publicDir = path.join(ROOT, 'public');

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://localhost');
      if (url.pathname.startsWith('/api/')) {
        const body = await readBody(req);
        const query = Object.fromEntries(url.searchParams.entries());
        const result = await dispatch(routes, req.method, url.pathname, query, body);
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
      return serveStatic(publicDir, url.pathname, res);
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
  return { server, ctx };
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    if (req.method === 'GET' || req.method === 'DELETE') return resolve({});
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > 1_000_000) {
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
      try { resolve(text ? JSON.parse(text) : {}); } catch (e) { reject(e); }
    });
    req.on('error', reject);
  });
}

function sendJson(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(data));
}

function serveStatic(dir, pathname, res) {
  let rel;
  try { rel = pathname === '/' ? 'index.html' : decodeURIComponent(pathname.slice(1)); }
  catch { res.writeHead(400, { 'Content-Type': 'text/plain' }); return res.end('Bad request'); }
  const file = path.resolve(dir, rel);
  if (!file.startsWith(dir + path.sep) && file !== dir) {
    res.writeHead(403);
    return res.end('Forbidden');
  }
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
  const { server } = createServer();
  const host = process.env.HOST ?? '127.0.0.1';
  server.listen(port, host, () => {
    console.log(`Attendance & Absence running at http://localhost:${port}  (bound to ${host})`);
  });
}
