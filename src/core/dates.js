// Date-only helpers. Dates are 'YYYY-MM-DD' strings and are never converted through local time zones.
const RE = /^\d{4}-\d{2}-\d{2}$/;
const pad = (n) => String(n).padStart(2, '0');

export function isDate(s) {
  if (typeof s !== 'string' || !RE.test(s)) return false;
  const [y, m, d] = s.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
}
const utc = (s) => {
  const [y, m, d] = s.split('-').map(Number);
  return Date.UTC(y, m - 1, d);
};
export function addDays(s, n) {
  return new Date(utc(s) + n * 864e5).toISOString().slice(0, 10);
}
/** b - a in whole days */
export function daysBetween(a, b) {
  return Math.round((utc(b) - utc(a)) / 864e5);
}
/** 0 = Sunday ... 6 = Saturday */
export function weekday(s) {
  return new Date(utc(s)).getUTCDay();
}
export function dateRange(from, to) {
  const out = [];
  for (let d = from; d <= to; d = addDays(d, 1)) out.push(d);
  return out;
}
export function monthRange(ym) {
  const [y, m] = ym.split('-').map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return [`${y}-${pad(m)}-01`, `${y}-${pad(m)}-${pad(last)}`];
}
/** Today's date in the configured time zone. */
export function todayIn(timeZone) {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}
