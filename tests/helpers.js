import { openDb } from '../src/core/db.js';
import { peopleService } from '../src/services/people.js';
import * as leave from '../src/services/leave.js';

/** Fresh in-memory database, a fixed "today", and the basic masters used by most rules. Calendar: 2027-03-13/14 is a weekend (Sat/Sun); 2027-03-15 is an ordinary Monday. */
export function setup(today = '2027-03-10') {
  const db = openDb(':memory:');
  const clock = { today: () => today, now: () => `${today}T09:00:00.000Z` };
  const dept = peopleService.createDepartment(db, { nameEn: 'Operations', nameAr: 'العمليات' });
  const annual = leave.leaveTypeService.create(db, { nameEn: 'Annual', maxLeavesPerPeriod: 30, allowHalfDay: true });
  const casual = leave.leaveTypeService.create(db, { nameEn: 'Casual', maxLeavesPerPeriod: 8, maxContinuousDays: 3, allowHalfDay: true });
  const unpaid = leave.leaveTypeService.create(db, { nameEn: 'Unpaid', isLwp: true, allowHalfDay: false });
  const mgr = peopleService.create(db, { firstName: 'Mona', lastName: 'Manager', departmentId: dept.id, joiningDate: '2025-01-01' });
  const emp = (extra = {}) => peopleService.create(db, {
    firstName: 'Eve', lastName: 'Employee', departmentId: dept.id,
    joiningDate: '2025-01-01', reportsToId: mgr.id, ...extra,
  });
  return { db, clock, dept, annual, casual, unpaid, mgr, emp };
}
