import { T } from './i18n.js';
import { isAttCode, attLabel, attBadge } from './statuses.js';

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

export function modal(title, html, { wide = false, onMount, footer = '' } = {}) {
  const ov = document.createElement('div');
  ov.className = 'overlay';
  ov.innerHTML = `<div class="dialog ${wide ? 'wide' : ''}" role="dialog" aria-modal="true" aria-labelledby="mt">
    <header><h2 id="mt">${esc(title)}</h2><button class="btn ghost sm" data-close aria-label="${esc(t('close'))}">✕</button></header>
    <div class="body">${html}</div>${footer ? `<footer>${footer}</footer>` : ''}</div>`;
  document.body.append(ov);
  const close = () => { ov.remove(); document.removeEventListener('keydown', onKey); };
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
export const exportLink = (path, params) => `<a class="btn sm" href="/api/export/${path}?${qs(params)}" download>⇩ ${esc(t('export'))}</a>`;
export const head = (title, crumb, actions = '') => `<div class="crumbs">${esc(crumb)}</div><div class="row" style="justify-content:space-between;margin-bottom:14px"><h1 style="margin:0">${esc(title)}</h1><div class="row">${actions}</div></div>`;
export const parseHash = () => {
  const h = location.hash.replace(/^#/, '') || '/dashboard';
  const [path, query = ''] = h.split('?');
  return { path, parts: path.split('/').filter(Boolean), query: Object.fromEntries(new URLSearchParams(query)) };
};
