import { openDb } from '../src/core/db.js';
import { peopleService, holidayService } from '../src/services/people.js';
import * as leave from '../src/services/leave.js';

/** Fresh in-memory database, a fixed "today", and the basic masters used by most rules. Calendar: 2027-03-13/14 is a weekend, 2027-03-15 a holiday. */
export function setup(today = '2027-03-10') {
  const db = openDb(':memory:');
  const clock = { today: () => today, now: () => `${today}T09:00:00.000Z` };
  const dept = peopleService.createDepartment(db, { nameEn: 'Operations', nameAr: 'العمليات' });
  const hl = holidayService.createList(db, { name: 'HL 2027', fromDate: '2027-01-01', toDate: '2027-12-31', weeklyOff: [0, 6] });
  holidayService.addHoliday(db, hl.id, { date: '2027-03-15', descriptionEn: 'Test holiday', descriptionAr: 'عطلة اختبار' });
  const annual = leave.leaveTypeService.create(db, { nameEn: 'Annual', maxLeavesPerPeriod: 30, allowHalfDay: true });
  const casual = leave.leaveTypeService.create(db, { nameEn: 'Casual', maxLeavesPerPeriod: 8, maxContinuousDays: 3, allowHalfDay: true });
  const unpaid = leave.leaveTypeService.create(db, { nameEn: 'Unpaid', isLwp: true, allowHalfDay: false });
  const mgr = peopleService.create(db, { firstName: 'Mona', lastName: 'Manager', departmentId: dept.id, joiningDate: '2025-01-01', holidayListId: hl.id });
  const emp = (extra = {}) => peopleService.create(db, {
    firstName: 'Eve', lastName: 'Employee', departmentId: dept.id, holidayListId: hl.id,
    joiningDate: '2025-01-01', reportsToId: mgr.id, ...extra,
  });
  return { db, clock, dept, hl, annual, casual, unpaid, mgr, emp };
}
