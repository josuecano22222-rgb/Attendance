import { createContext } from '../src/app.js';
import { seedDemo, hasData } from '../src/services/seed.js';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { db, clock } = createContext(process.env.ATTEND_DB ?? path.join(root, 'data', 'attendance.sqlite'));
if (hasData(db)) {
  console.log('Database already has data. Nothing was changed.');
} else {
  console.log(JSON.stringify(seedDemo(db, clock), null, 2));
}
db.close();
