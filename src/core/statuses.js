// The ten attendance status codes used on the monthly sheet and in the Attendance Tool.
// Every code can be marked by hand. An approved leave application also writes LV (or HP
// for a half day) and links the record to the application; marking LV directly from the
// attendance register records the leave day without a leave application (and therefore
// without a leave-ledger debit).
// PRESENT_CODES are the codes that count as present (worked) for dashboards and for the
// rule that leave cannot cover a day that was already worked. HA/HP are half days, so
// they are deliberately not full-present codes.
export const STATUSES = [
  { code: 'P', en: 'Present', ar: 'حاضر', color: '#15803d', hint: 'Present at work for the full day.', manual: true },
  { code: 'L', en: 'Late', ar: 'حاضر متأخر', color: '#b45309', hint: 'Present, but arrived late.', manual: true },
  { code: 'A', en: 'Absent', ar: 'غائب', color: '#b91c1c', hint: 'Not present, and not on approved leave.', manual: true },
  { code: 'FP', en: 'Full Permission', ar: 'إذن يوم كامل', color: '#0e7490', hint: 'Authorised full-day permission: away from work all day. It is not a present code and is not charged through a leave application.', manual: true },
  { code: 'HA', en: 'Half Absent', ar: 'نصف غياب', color: '#c2410c', hint: 'Present for half of the day and absent for the other half.', manual: true },
  { code: 'HP', en: 'Half Day Leave', ar: 'نصف يوم إجازة', color: '#2563eb', hint: 'Half-day leave: half the day is on approved leave and the other half is worked. Written automatically by a half-day leave application; it can also be marked by hand.', manual: true },
  { code: 'LV', en: 'On Leave', ar: 'في إجازة', color: '#7c3aed', hint: 'On leave. Written by an approved leave application, or marked directly on the attendance record without a leave request (a direct mark does not debit the leave ledger).', manual: true },
  { code: 'S', en: 'Sick', ar: 'مريض', color: '#be185d', hint: 'Unable to attend because of sickness.', manual: true },
  { code: 'TA', en: 'On Assignment', ar: 'مأمورية عمل', color: '#0284c7', hint: 'Present on duty away from the office on an assignment or work travel.', manual: true },
  { code: 'TC', en: 'Training Course', ar: 'دورة تدريبية', color: '#4d7c0f', hint: 'Present attending an approved training course.', manual: true },
];

export const CODES = STATUSES.map((s) => s.code);
export const MANUAL_CODES = STATUSES.filter((s) => s.manual).map((s) => s.code);
export const PRESENT_CODES = ['P', 'L', 'TA', 'TC'];

const BY_CODE = new Map(STATUSES.map((s) => [s.code, s]));
export const statusByCode = (code) => BY_CODE.get(code) ?? null;
export const isStatusCode = (code) => BY_CODE.has(code);
export const isManualCode = (code) => MANUAL_CODES.includes(code);
export const isPresentCode = (code) => PRESENT_CODES.includes(code);
/** English name for messages, e.g. "Present (P)"; falls back to the raw value. */
export const statusLabel = (code) => BY_CODE.get(code)?.en ?? String(code ?? '');
