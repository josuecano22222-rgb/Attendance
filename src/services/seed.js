import { transaction } from './common.js';
import { peopleService, holidayService } from './people.js';
import * as leave from './leave.js';

export function hasData(db) {
  return db.prepare('SELECT COUNT(*) n FROM employees').get().n > 0 || db.prepare('SELECT COUNT(*) n FROM leave_types').get().n > 0;
}

/** Demo data in English and Arabic, for trying the app. Idempotent only on an empty database. */
export function seedDemo(db, clock) {
  return transaction(db, () => {
    const dep = (en, ar) => peopleService.createDepartment(db, { nameEn: en, nameAr: ar });
    const ops = dep('Operations', 'العمليات');
    const fin = dep('Finance', 'المالية');
    const it = dep('IT', 'تقنية المعلومات');
    const branch = peopleService.createBranch(db, { nameEn: 'Head Office', nameAr: 'المكتب الرئيسي' });
    const desig = ['Manager', 'Specialist', 'Analyst'].map((n, i) => peopleService.createDesignation(db, { nameEn: n, nameAr: ['مدير', 'أخصائي', 'محلل'][i] }));
    const hl = holidayService.createList(db, { name: 'Holidays 2027', fromDate: '2027-01-01', toDate: '2027-12-31', weeklyOff: [0, 6] });
    for (const [d, en, ar] of [['2027-01-01', 'New Year', 'رأس السنة'], ['2027-04-27', 'King\'s Day', 'عيد الملك'], ['2027-05-05', 'Liberation Day', 'يوم التحرير'], ['2027-12-25', 'Christmas Day', 'عيد الميلاد']]) {
      holidayService.addHoliday(db, hl.id, { date: d, descriptionEn: en, descriptionAr: ar });
    }
    const people = [
      ['Ada', 'Admin', 'Operations', 'Married'],
      ['Omar', 'Rahman', 'Operations', 'Single'],
      ['Lina', 'Haddad', 'Finance', 'Married'],
      ['Sam', 'Visser', 'IT', 'Single'],
    ];
    const created = [];
    for (const [first, last, deptEn, maritalStatus] of people) {
      const dept = db.prepare('SELECT id FROM departments WHERE name_en = ?').get(deptEn).id;
      created.push(peopleService.create(db, {
        firstName: first, lastName: last, maritalStatus, departmentId: dept, branchId: branch.id,
        designationId: desig[created.length % 3].id, holidayListId: hl.id, joiningDate: '2026-01-05',
        email: `${first.toLowerCase()}.${last.toLowerCase()}@example.com`, phone: '',
      }));
    }
    // A reporting line: the first employee manages the others.
    for (const e of created.slice(1)) {
      peopleService.update(db, e.id, {
        firstName: e.first_name, lastName: e.last_name, maritalStatus: e.marital_status, departmentId: e.department_id, branchId: e.branch_id,
        designationId: e.designation_id, holidayListId: hl.id, joiningDate: e.joining_date, email: e.email,
        phone: e.phone, status: 'Active', reportsToId: created[0].id,
      });
    }
    const types = [
      { nameEn: 'Annual Leave', nameAr: 'إجازة سنوية', maxLeavesPerPeriod: 30, color: '#2563eb', allowHalfDay: true },
      { nameEn: 'Sick Leave', nameAr: 'إجازة مرضية', maxLeavesPerPeriod: 20, color: '#dc2626', allowHalfDay: true },
      { nameEn: 'Casual Leave', nameAr: 'إجازة عارضة', maxLeavesPerPeriod: 8, color: '#f59e0b', allowHalfDay: true },
      { nameEn: 'Unpaid Leave', nameAr: 'إجازة بدون راتب', isLwp: true, color: '#6b7280', allowHalfDay: false },
      { nameEn: 'Family Leave', nameAr: 'إجازة الأسرة', maritalEligibility: 'Married', maxLeavesPerPeriod: 5, color: '#9333ea', allowHalfDay: true },
      { nameEn: 'Training Leave', nameAr: 'إجازة تدريبية', departmentIds: [ops.id, it.id], maxLeavesPerPeriod: 10, color: '#0f766e', allowHalfDay: true },
    ].map((t) => leave.leaveTypeService.create(db, t));
    const policy = leave.policyService.create(db, clock, {
      name: 'Standard 2027',
      rows: [
        { leaveTypeId: types[0].id, annual: 18, annualMarried: 21 },
        { leaveTypeId: types[1].id, annual: 6 },
        { leaveTypeId: types[2].id, annual: 8 },
        { leaveTypeId: types[4].id, annual: 5 },
        { leaveTypeId: types[5].id, annual: 3 },
      ],
    });
    leave.policyService.submit(db, clock, policy.id);
    for (const e of created) leave.assignPolicy(db, clock, { employeeId: e.id, policyId: policy.id, fromDate: '2027-01-01', toDate: '2027-12-31' });
    return { departments: 3, employees: created.length, leaveTypes: types.length, policy: policy.name, holidayList: hl.name };
  });
}
