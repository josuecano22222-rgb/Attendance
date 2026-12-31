// Database backup / restore (audit D43).
// Backups are real SQLite files made with VACUUM INTO, so a restore brings back
// the exact data. Restore validates the file (integrity check, required tables,
// migration on a scratch copy) before anything is replaced, then transfers the
// rows into the live connection inside one transaction.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { openDb } from '../core/db.js';
import { bad } from '../core/errors.js';
import { transaction } from './common.js';

const REQUIRED_TABLES = ['employees', 'attendance', 'leave_ledger', 'leave_allocations', 'settings'];

function tempFile(tag) {
  return path.join(os.tmpdir(), `attendance-${tag}-${Date.now()}-${randomUUID()}.sqlite`);
}

function tableNames(db) {
  return db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY rowid").all().map((r) => r.name);
}

function rowCounts(db, tables) {
  const counts = {};
  for (const name of tables) {
    counts[name] = db.prepare(`SELECT COUNT(*) AS n FROM "${name.replaceAll('"', '""')}"`).get().n;
  }
  return counts;
}

/** Saves a timestamped copy of the live database into `dir` and returns the file name. */
export function saveAutoBackup(db, dir, label = 'auto') {
  fs.mkdirSync(dir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const name = `attendance-${label}-${stamp}.sqlite`;
  const dest = path.join(dir, name);
  db.exec(`VACUUM INTO '${dest.replaceAll("'", "''")}'`);
  // Keep at most the 10 newest auto-backups per label.
  const mine = fs.readdirSync(dir).filter((f) => f.startsWith(`attendance-${label}-`) && f.endsWith('.sqlite')).sort();
  for (const old of mine.slice(0, Math.max(0, mine.length - 10))) fs.rmSync(path.join(dir, old), { force: true });
  return name;
}

/** Creates a consistent backup of the live database and returns it as a Buffer. */
export function createBackupBuffer(db) {
  const dest = tempFile('backup');
  try {
    db.exec(`VACUUM INTO '${dest.replaceAll("'", "''")}'`);
    return fs.readFileSync(dest);
  } finally {
    fs.rmSync(dest, { force: true });
  }
}

/**
 * Validates an uploaded backup file on a scratch copy (integrity check first,
 * then a full open+migrate). Returns { file, counts, userVersion } and keeps the
 * migrated scratch file for the caller to transfer from; caller must unlink it.
 */
export function validateBackupBuffer(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) throw bad('Backup file is empty');
  if (!buffer.subarray(0, 16).equals(Buffer.from('SQLite format 3\u0000'))) {
    throw bad('Backup file is not a SQLite database');
  }
  const file = tempFile('restore-check');
  fs.writeFileSync(file, buffer);
  try {
    const probe = new DatabaseSync(file, { readOnly: true });
    try {
      const integrity = probe.prepare('PRAGMA integrity_check').all().map((r) => Object.values(r)[0]);
      if (integrity.length !== 1 || integrity[0] !== 'ok') throw bad('Backup file failed its integrity check');
      const present = new Set(tableNames(probe));
      const missing = REQUIRED_TABLES.filter((t) => !present.has(t));
      if (missing.length) throw bad(`Backup file is missing required table(s): ${missing.join(', ')}`);
    } finally {
      probe.close();
    }
    // Open (and migrate) the scratch copy so older backups restore cleanly.
    const scratch = openDb(file);
    try {
      const tables = tableNames(scratch);
      const userVersion = scratch.prepare('PRAGMA user_version').get().user_version;
      return { file, counts: rowCounts(scratch, tables), userVersion, tables };
    } finally {
      scratch.close();
    }
  } catch (e) {
    fs.rmSync(file, { force: true });
    if (e && /integrity|required table|not a SQLite|empty/i.test(e.message ?? '')) throw e;
    throw bad('Backup file could not be read as an attendance database');
  }
}

/**
 * Replaces the live database contents with a validated backup.
 * Caller must pass confirmation === 'RESTORE'.
 */
export function restoreBackup(db, buffer, confirmation, opts = {}) {
  if (confirmation !== 'RESTORE') throw bad('Restoring requires confirmation: type RESTORE');
  const checked = validateBackupBuffer(buffer);
  // A-28: recovery point first — the pre-restore database is saved (timestamped,
  // pruned to the newest 10) so a mistaken restore is itself reversible.
  const autoBackupDir = opts.backupDir ?? path.join(os.tmpdir(), 'attendance-auto-backups');
  const autoBackup = saveAutoBackup(db, autoBackupDir, 'pre-restore');
  const source = new DatabaseSync(checked.file, { readOnly: true });
  const before = rowCounts(db, tableNames(db));
  try {
    const tables = checked.tables;
    const columnsOf = (conn, table) => conn.prepare(`PRAGMA table_info("${table.replaceAll('"', '""')}")`).all().map((r) => r.name);
    const sourceRows = new Map();
    for (const table of tables) {
      const cols = columnsOf(source, table);
      sourceRows.set(table, { cols, rows: source.prepare(`SELECT * FROM "${table.replaceAll('"', '""')}"`).all() });
    }
    const sequence = (() => {
      const has = source.prepare("SELECT 1 AS one FROM sqlite_master WHERE type = 'table' AND name = 'sqlite_sequence'").get();
      return has ? source.prepare('SELECT name, seq FROM sqlite_sequence').all() : [];
    })();

    db.exec('PRAGMA foreign_keys = OFF');
    try {
      transaction(db, () => {
        for (const table of tables) db.exec(`DELETE FROM "${table.replaceAll('"', '""')}"`);
        for (const table of tables) {
          const { cols, rows } = sourceRows.get(table);
          if (!rows.length || !cols.length) continue;
          const stmt = db.prepare(`INSERT INTO "${table.replaceAll('"', '""')}" (${cols.map((c) => `"${c}"`).join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`);
          for (const row of rows) stmt.run(...cols.map((c) => row[c]));
        }
        const hasSequence = db.prepare("SELECT 1 AS one FROM sqlite_master WHERE type = 'table' AND name = 'sqlite_sequence'").get();
        if (hasSequence) {
          db.exec('DELETE FROM sqlite_sequence');
          const stmt = db.prepare('INSERT INTO sqlite_sequence (name, seq) VALUES (?, ?)');
          for (const s of sequence) stmt.run(s.name, s.seq);
        }
        const fkProblems = db.prepare('PRAGMA foreign_key_check').all();
        if (fkProblems.length) throw bad('Backup data failed its foreign-key check; nothing was restored');
      });
    } finally {
      db.exec('PRAGMA foreign_keys = ON');
    }
    const after = rowCounts(db, tableNames(db));
    return { ok: true, before, after, restoredTables: tables.length, autoBackup, autoBackupDir };
  } finally {
    source.close();
    fs.rmSync(checked.file, { force: true });
    for (const suffix of ['-wal', '-shm', '-journal']) fs.rmSync(checked.file + suffix, { force: true });
  }
}
