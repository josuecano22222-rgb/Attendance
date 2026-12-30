import { T } from './i18n.js';
import { isAttCode, attLabel, attBadge } from './statuses.js';
import { ic } from './icons.js';

export { ic };

// ---------- shared state and helpers used by every page ----------
export const S = { settings: {}, meta: null, lang: 'en' };
export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
export const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const t = (k) => {
  const pair = T[k];
  if (!pair) return k;
  return S.lang === 'ar' ? pair[1] : pair[0];
};
export const norm = (s) => String(s ?? '').normalize('NFKC').replace(/[\u064B-\u065F\u0670]/g, '').replace(/[إأآ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه').toLowerCase();
const stKey = (s) => 'status_' + String(s).replace(/ /g, '_');
export const statusText = (s) => (isAttCode(s) ? attLabel(s) : t(stKey(s)));
export const chip = (status, label) => {
  if (isAttCode(status) && !label) return attBadge(status);
  const map = { Approved: 'st-ok', Open: 'st-warn', Rejected: 'st-err', Cancelled: 'st-neutral', Active: 'st-ok', Inactive: 'st-neutral', Suspended: 'st-err', 'On Notice': 'st-warn', Left: 'st-neutral' };
  return `<span class="chip ${map[status] ?? 'st-neutral'}">${esc(label ?? t(stKey(status)))}</span>`;
};
export const deptName = (d) => (S.lang === 'ar' && d?.name_ar ? d.name_ar : d?.name_en ?? d?.department_en ?? '');
export const pick = (en, ar) => (S.lang === 'ar' && ar ? ar : en);
export const empName = (e) => pick(e.full_name || `${e.first_name} ${e.last_name}`.trim(), e.full_name_ar);
export const num = (n) => new Intl.NumberFormat(S.lang === 'ar' ? 'ar-EG-u-nu-latn' : 'en', { maximumFractionDigits: 2 }).format(n ?? 0);
export const fmtDate = (d) => (d ? new Intl.DateTimeFormat(S.lang === 'ar' ? 'ar' : 'en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(new Date(d.slice(0, 10) + 'T00:00:00Z')) : '');
export const wkName = (i) => t('weekdayNames').split(',')[i];
export const addDay = (s) => { const d = new Date(s + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + 1); return d.toISOString().slice(0, 10); };
export const qs = (obj) => new URLSearchParams(Object.entries(obj).filter(([, v]) => v !== '' && v != null)).toString();

export async function api(method, path, body) {
  const res = await fetch('/api' + path, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  if (!res.ok) {
    let data = {};
    try { data = await res.json(); } catch { /* not JSON */ }
    const err = new Error(data.error?.message || res.statusText);
    err.code = data.error?.code;
    err.details = data.error?.details;
    throw err;
  }
  return res.json();
}
export const get = (p) => api('GET', p);
export const post = (p, b) => api('POST', p, b ?? {});
export const put = (p, b) => api('PUT', p, b ?? {});
export const del = (p) => api('DELETE', p);

/** Asks the router to redraw the current page. */
export const refresh = () => window.dispatchEvent(new Event('app:refresh'));

export function toast(msg, kind = 'ok') {
  const el = document.createElement('div');
  el.className = `toast ${kind}`;
  el.setAttribute('role', 'status');
  el.textContent = msg;
  $('#toasts')?.append(el);
  setTimeout(() => el.remove(), kind === 'err' ? 6000 : 3200);
}
export function fail(e) {
  if (e.code === 'WARNINGS') return;
  toast(e.message, 'err');
}

export function modal(title, html, { wide = false, onMount, footer = '', confirmDiscard = null } = {}) {
  const ov = document.createElement('div');
  ov.className = 'overlay';
  ov.innerHTML = `<div class="dialog ${wide ? 'wide' : ''}" role="dialog" aria-modal="true" aria-labelledby="mt">
    <header><h2 id="mt">${esc(title)}</h2><button class="btn ghost icon-btn-sm" data-close aria-label="${esc(t('close'))}" data-tip="${esc(t('close'))}">${ic('x')}</button></header>
    <div class="body">${html}</div>${footer ? `<footer>${footer}</footer>` : ''}</div>`;
  document.body.append(ov);
  const close = (force = false) => {
    if (!force && confirmDiscard && !confirmDiscard()) return;
    ov.remove();
    document.removeEventListener('keydown', onKey);
  };
  const onKey = (e) => { if (e.key === 'Escape') close(); };
  document.addEventListener('keydown', onKey);
  ov.addEventListener('click', (e) => { if (e.target === ov || e.target.closest('[data-close]')) close(); });
  onMount?.(ov, close);
  ov.querySelector('input,select,textarea')?.focus();
  return { el: ov, close };
}

export function formValues(form) {
  const out = {};
  for (const el of $$('[name]', form)) {
    if (el.type === 'checkbox') out[el.name] = el.checked;
    else if (el.type === 'number') out[el.name] = el.value === '' ? null : Number(el.value);
    else out[el.name] = el.value === '' ? null : el.value;
  }
  return out;
}
export const opts = (rows, val, label, selected, blank) =>
  (blank != null ? `<option value="">${esc(blank)}</option>` : '') +
  rows.map((r) => `<option value="${esc(r[val])}" ${String(r[val]) === String(selected ?? '') ? 'selected' : ''}>${esc(label(r))}</option>`).join('');
export const field = (label, inner, req = false) => `<label class="field"><span class="${req ? 'req' : ''}">${esc(label)}</span>${inner}</label>`;
export const empty = (title, hint = '', cta = '') => `<div class="empty"><div style="font-size:15px;font-weight:600;color:var(--ink)">${esc(title)}</div>${hint ? `<div>${esc(hint)}</div>` : ''}${cta}</div>`;
// ---------- exports: CSV / Excel / PDF with customizable header & footer ----------
const exportRegistry = new Map();
let exportSeq = 0;
const EXPORT_TITLES = () => ({ employees: t('employees'), attendance: t('attendance'), 'leave-applications': t('leaveApplications'), ledger: t('ledger'), monthly: t('monthlySheet') });
export const exportLink = (path, params = {}, title2 = '') => {
  const id = ++exportSeq;
  exportRegistry.set(id, { path, params, title2: title2 || EXPORT_TITLES()[path] || '' });
  return `<button type="button" class="btn sm icon-only" data-export-id="${id}" aria-label="${esc(t('export'))}" data-tip="${esc(t('export'))}" data-tip-pos="bottom">${ic('download')}</button>`;
};
export function downloadExport(path, params, o) {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params ?? {})) if (v !== '' && v != null) q.set(k, String(v));
  q.set('format', o.format);
  q.set('line1', o.line1); q.set('line2', o.line2); q.set('footer', o.footer);
  q.set('showDate', o.showDate ? '1' : '0'); q.set('pageNumbers', o.pageNumbers ? '1' : '0');
  const a = document.createElement('a');
  a.href = `/api/export/${path}?${q.toString()}`;
  a.download = '';
  document.body.appendChild(a);
  a.click();
  a.remove();
}
export function exportDialog({ pathKey = 'generic', title2 = '', onExport }) {
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem('att.exportDefaults') || '{}'); } catch { /* defaults only */ }
  const line2Init = saved.line2ByPath?.[pathKey] ?? title2;
  modal(t('export'), `<form id="exp-f" class="form-grid">
    ${field(t('exportFormat'), `<select name="format">${opts([{ v: 'xlsx', l: t('fmtExcel') }, { v: 'pdf', l: t('fmtPdf') }, { v: 'csv', l: t('fmtCsv') }], 'v', (r) => r.l, saved.format ?? 'xlsx')}</select>`)}
    ${field(t('exportHeader1'), `<input name="line1" value="${esc(saved.line1 ?? S.settings.company_name ?? '')}">`)}
    ${field(t('exportHeader2'), `<input name="line2" value="${esc(line2Init)}">`)}
    ${field(t('exportFooter'), `<input name="footer" value="${esc(saved.footer ?? '')}">`)}
    <label class="check"><input type="checkbox" name="showDate" ${saved.showDate === false ? '' : 'checked'}> ${esc(t('exportShowDate'))}</label>
    <label class="check"><input type="checkbox" name="pageNumbers" ${saved.pageNumbers === false ? '' : 'checked'}> ${esc(t('exportPageNumbers'))}</label>
    <div style="grid-column:1/-1" class="row"><button class="btn primary" type="submit">${esc(t('export'))}</button><button class="btn" type="button" data-close>${esc(t('cancel'))}</button></div></form>`, {
    wide: true,
    onMount: (ov, close) => {
      $('#exp-f', ov).onsubmit = async (e) => {
        e.preventDefault();
        const v = formValues(e.target);
        const o = { format: v.format || 'xlsx', line1: v.line1 ?? '', line2: v.line2 ?? '', footer: v.footer ?? '', showDate: !!v.showDate, pageNumbers: !!v.pageNumbers };
        try {
          localStorage.setItem('att.exportDefaults', JSON.stringify({
            format: o.format, line1: o.line1, footer: o.footer, showDate: o.showDate, pageNumbers: o.pageNumbers,
            line2ByPath: { ...(saved.line2ByPath ?? {}), [pathKey]: o.line2 },
          }));
        } catch { /* storage unavailable */ }
        try { await onExport(o); close(); } catch (err) { fail(err); }
      };
    },
  });
}
if (typeof document !== 'undefined') {
  document.addEventListener('click', (e) => {
    const b = e.target.closest?.('[data-export-id]');
    if (!b) return;
    const rec = exportRegistry.get(Number(b.dataset.exportId));
    if (rec) exportDialog({ pathKey: rec.path, title2: rec.title2, onExport: (o) => downloadExport(rec.path, rec.params, o) });
  });
}
export const head = (title, crumb, actions = '', desc = '') => `<div class="crumbs">${esc(crumb)}</div><div class="row" style="justify-content:space-between;margin-bottom:14px"><h1 style="margin:0">${esc(title)}</h1><div class="row">${actions}</div></div>${desc ? `<p class="page-desc">${esc(desc)}</p>` : ''}`;
export const parseHash = () => {
  const h = location.hash.replace(/^#/, '') || '/dashboard';
  const [path, query = ''] = h.split('?');
  return { path, parts: path.split('/').filter(Boolean), query: Object.fromEntries(new URLSearchParams(query)) };
};
