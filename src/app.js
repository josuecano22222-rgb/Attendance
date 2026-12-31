// Composition root: opens the database and wires the clock. The services are plain functions over (db, clock, input).
import { openDb } from './core/db.js';
import { todayIn } from './core/dates.js';
import { getSetting } from './services/common.js';
import { syncAllEntitlements } from './services/leavesettings.js';

export function createContext(file) {
  const db = openDb(file);
  const clock = {
    today: () => todayIn(getSetting(db, 'timezone') ?? 'Europe/Amsterdam'),
    now: () => new Date().toISOString(),
  };
  // A-05: monthly accruals used to depend on someone opening a profile tab.
  // Top everything up (and roll last year's carry-over) whenever the app starts;
  // attendance writes and profile views keep balances current between restarts.
  try { syncAllEntitlements(db, clock); } catch (e) { console.warn('[startup] Entitlement sync skipped:', e.message); }
  return { db, clock, dbFile: file };
}
