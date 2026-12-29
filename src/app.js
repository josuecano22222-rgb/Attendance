// Composition root: opens the database and wires the clock. The services are plain functions over (db, clock, input).
import { openDb } from './core/db.js';
import { todayIn } from './core/dates.js';
import { getSetting } from './services/common.js';

export function createContext(file) {
  const db = openDb(file);
  const clock = {
    today: () => todayIn(getSetting(db, 'timezone') ?? 'Europe/Amsterdam'),
    now: () => new Date().toISOString(),
  };
  return { db, clock };
}
