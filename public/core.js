import { T, translateApiMessage } from './i18n.js';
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
export const empName = (e) => pick(e.full_name || [e.first_name, e.middle_name, e.last_name, e.family_name].filter(Boolean).join(' '), e.full_name_ar);
/** Employee display everywhere: the Title (primary identifier) first, then the full name. */
export const empLabel = (e) => {
  if (!e) return '';
  const name = e.name ?? e.employee_name ?? empName(e);
  return [e.title, name].filter(Boolean).join(' · ');
};
export const num = (n) => new Intl.NumberFormat(S.lang === 'ar' ? 'ar-EG-u-nu-latn' : 'en', { maximumFractionDigits: 2 }).format(n ?? 0);
export const fmtDate = (d) => (d ? new Intl.DateTimeFormat(S.lang === 'ar' ? 'ar' : 'en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(new Date(d.slice(0, 10) + 'T00:00:00Z')) : '');
export const fmtDateTime = (iso) => {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  try {
    return new Intl.DateTimeFormat(S.lang === 'ar' ? 'ar' : 'en-GB', {
      day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit',
      timeZone: S.settings.timezone || undefined,
    }).format(d);
  } catch { return d.toLocaleString(); }
};
const SOURCE_KEYS = { Manual: 'source_Manual', Tool: 'source_Tool', Leave: 'source_Leave', 'Auto Check-in': 'source_Auto', 'Attendance Request': 'source_Request' };
export const sourceText = (s) => (SOURCE_KEYS[s] ? t(SOURCE_KEYS[s]) : s ?? '');
export const txText = (tx) => { const k = `tx_${tx}`; return T[k] ? t(k) : String(tx ?? '').replace(/_/g, ' '); };
const ACTIVITY_KEYS = {
  create: 'activityCreated', update: 'activityUpdated', delete: 'activityDeleted',
  submit: 'activitySubmitted', approve: 'activityApproved', reject: 'activityRejected', cancel: 'activityCancelled',
};
const FIELD_LABELS = {
  firstName: 'firstName', middleName: 'middleName', lastName: 'lastName', familyName: 'familyName',
  employeeNumber: 'employeeId', departmentId: 'department',
  maritalStatus: 'maritalStatus', status: 'status', joiningDate: 'joiningDate', relievingDate: 'relievingDate',
  email: 'email', phone: 'phone', title: 'title',
};
/** Human sentence for an audit row; raw JSON stays available under a Details toggle. */
export function activityText(action, detailRaw) {
  let detail = {};
  try { detail = JSON.parse(detailRaw || '{}'); } catch { detail = {}; }
  const key = ACTIVITY_KEYS[action];
  let sentence = key ? t(key) : String(action ?? '');
  if (detail.employeeNumber) sentence += ` · ${detail.employeeNumber}`;
  if (Array.isArray(detail.changed) && detail.changed.length) {
    sentence += ` — ${t('activityChangedFields')}: ${detail.changed.map((f) => (FIELD_LABELS[f] ? t(FIELD_LABELS[f]) : f)).join(', ')}`;
  }
  const raw = String(detailRaw ?? '');
  const hasRaw = raw && raw !== '{}';
  return `${esc(sentence)}${hasRaw ? `<details><summary class="small muted">${esc(t('activityDetails'))}</summary><pre class="small" style="white-space:pre-wrap">${esc(raw)}</pre></details>` : ''}`;
}
export const cappedNotice = (n) => `<div class="notice warn" style="margin-bottom:12px">${esc(t('resultsCapped').replace('{n}', String(n)))}</div>`;
export const crumbLink = (label, href) => `<a href="${esc(href)}">${esc(label)}</a>`;
export const wkName = (i) => t('weekdayNames').split(',')[i];
/** Full weekday name, e.g. "Saturday" / "السبت" (i = 0..6, 0 = Sunday). */
export const wkLong = (i) => t('weekdayLong').split(',')[i] ?? wkName(i) ?? '';
/** Full weekday name for a YYYY-MM-DD date, or '' when the date is missing/invalid. */
export const dayNameFor = (dateStr) => {
  const s = String(dateStr ?? '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return '';
  const d = new Date(s + 'T00:00:00Z');
  if (Number.isNaN(d.getTime())) return '';
  return wkLong(d.getUTCDay());
};
/**
 * Day-of-week readout next to every date field: wraps each input[type=date] in
 * .date-day and shows the weekday name as soon as a date is selected.
 * Idempotent — safe to call after every render, modal, or value change.
 */
export function syncDateLabels(root = document) {
  const scope = root?.querySelectorAll ? root : document;
  scope.querySelectorAll('input[type="date"]').forEach((inp) => {
    let box = inp.closest('.date-day');
    if (!box) {
      box = document.createElement('span');
      box.className = 'date-day';
      inp.parentNode.insertBefore(box, inp);
      box.appendChild(inp);
      const tag = document.createElement('span');
      tag.className = 'wk-day';
      tag.setAttribute('data-wk-for', inp.name || inp.id || '');
      tag.setAttribute('aria-live', 'polite');
      box.appendChild(tag);
    }
    const tag = box.querySelector('.wk-day');
    const name = dayNameFor(inp.value);
    if (tag) {
      tag.textContent = name;
      tag.hidden = !name;
    }
  });
}
if (typeof document !== 'undefined') {
  const resync = () => { try { syncDateLabels(document); } catch { /* keep UI responsive */ } };
  document.addEventListener('input', (e) => { if (e.target?.type === 'date') resync(); }, true);
  document.addEventListener('change', (e) => { if (e.target?.type === 'date') resync(); }, true);
  // Programmatic fills (edit forms) do not fire input events: catch them on the next tick after a click.
  document.addEventListener('click', () => { setTimeout(resync, 0); }, true);
}
export const addDay = (s) => { const d = new Date(s + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + 1); return d.toISOString().slice(0, 10); };
export const qs = (obj) => new URLSearchParams(Object.entries(obj).filter(([, v]) => v !== '' && v != null)).toString();

export function apiToken() {
  const m = document.cookie.match(/(?:^|;\s*)attendance_token=([^;]+)/);
  return m ? decodeURIComponent(m[1]) : '';
}

/** The server issues the per-launch token as a cookie; fetch meta once if it is missing. */
export async function ensureApiToken() {
  if (!apiToken()) { try { await fetch('/api/meta'); } catch { /* meta load will surface real errors */ } }
  return apiToken();
}

export async function api(method, path, body) {
  const headers = {};
  if (method !== 'GET') {
    const token = await ensureApiToken();
    if (token) headers['X-Attendance-Token'] = token;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
  }
  const res = await fetch('/api' + path, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
  if (!res.ok) {
    let data = {};
    try { data = await res.json(); } catch { /* not JSON */ }
    if (res.status === 401 && !path.startsWith('/auth/')) {
      // Session expired or never signed in: reload into the sign-in gate (A-01).
      try {
        if (!sessionStorage.getItem('att.authRedirect')) {
          sessionStorage.setItem('att.authRedirect', '1');
          location.reload();
        }
      } catch { /* storage unavailable */ }
    }
    const err = new Error(translateApiMessage(data.error?.message || res.statusText, S.lang));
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
  if (kind === 'err') {
    el.setAttribute('role', 'alert');
    const dismiss = document.createElement('button');
    dismiss.className = 'toast-x';
    dismiss.setAttribute('aria-label', t('close'));
    dismiss.textContent = '×';
    dismiss.onclick = () => el.remove();
    el.append(dismiss);
  } else setTimeout(() => el.remove(), 3200);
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
  const previouslyFocused = document.activeElement;
  document.body.append(ov);
  syncDateLabels(ov);
  const focusables = () => [...ov.querySelectorAll('a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), summary, [tabindex]:not([tabindex="-1"])')]
    .filter((el) => el.getClientRects().length > 0);
  const close = async (force = false) => {
    if (!force && confirmDiscard && !(await confirmDiscard())) return;
    ov.remove();
    document.removeEventListener('keydown', onKey, true);
    if (previouslyFocused && document.contains(previouslyFocused)) {
      try { previouslyFocused.focus({ preventScroll: true }); } catch { /* element may not be focusable */ }
    }
  };
  const onKey = (e) => {
    if (e.key === 'Escape') { close(); return; }
    if (e.key !== 'Tab') return;
    const items = focusables();
    if (!items.length) return;
    const first = items[0];
    const last = items[items.length - 1];
    if (e.shiftKey && (document.activeElement === first || !ov.contains(document.activeElement))) {
      e.preventDefault(); last.focus();
    } else if (!e.shiftKey && (document.activeElement === last || !ov.contains(document.activeElement))) {
      e.preventDefault(); first.focus();
    }
  };
  document.addEventListener('keydown', onKey, true);
  ov.addEventListener('click', (e) => { if (e.target === ov || e.target.closest('[data-close]')) close(); });
  onMount?.(ov, close);
  syncDateLabels(ov);
  ov.querySelector('input,select,textarea')?.focus();
  return { el: ov, close };
}

/** Styled confirmation naming the record and its effect (audit D23). Resolves true/false. */
export function confirmAction(message, confirmLabel = null, danger = true) {
  return new Promise((resolve) => {
    let settled = false;
    const done = (v) => { if (!settled) { settled = true; observer.disconnect(); resolve(v); } };
    const m = modal(t('confirmAction'), `<p style="margin:0">${esc(message)}</p>`, {
      footer: `<button class="btn" id="ca-cancel" type="button">${esc(t('cancel'))}</button><button class="btn ${danger ? 'danger' : 'primary'}" id="ca-ok" type="button">${esc(confirmLabel ?? t('delete'))}</button>`,
      onMount: (ov, close) => {
        ov.querySelector('#ca-cancel').onclick = () => { done(false); close(true); };
        ov.querySelector('#ca-ok').onclick = () => { done(true); close(true); };
        ov.querySelector('#ca-ok').focus();
      },
    });
    const observer = new MutationObserver(() => { if (!m.el.isConnected) done(false); });
    observer.observe(document.body, { childList: true, subtree: true });
  });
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
  q.set('lang', o.headerLang ?? 'ar');
  const a = document.createElement('a');
  a.href = `/api/export/${path}?${q.toString()}`;
  a.download = '';
  document.body.appendChild(a);
  a.click();
  a.remove();
}
export function exportDialog({ pathKey = 'generic', title2 = '', onExport, serverHeaders = true }) {
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem('att.exportDefaults') || '{}'); } catch { /* defaults only */ }
  const line2Init = saved.line2ByPath?.[pathKey] ?? title2;
  modal(t('export'), `<form id="exp-f" class="form-grid">
    ${field(t('exportFormat'), `<select name="format">${opts([{ v: 'xlsx', l: t('fmtExcel') }, { v: 'pdf', l: t('fmtPdf') }, { v: 'csv', l: t('fmtCsv') }], 'v', (r) => r.l, saved.format ?? 'xlsx')}</select>`)}
    ${serverHeaders ? field(t('exportHeaderLang'), `<select name="headerLang">${opts([{ v: 'ar', l: t('langArabic') }, { v: 'en', l: t('langEnglish') }], 'v', (r) => r.l, saved.headerLang ?? 'ar')}</select>`) : ''}
    ${field(t('exportHeader1'), `<input name="line1" value="${esc(saved.line1 ?? S.settings.company_name ?? '')}">`)}
    ${field(t('exportHeader2'), `<input name="line2" value="${esc(line2Init)}">`)}
    ${field(t('exportFooter'), `<input name="footer" value="${esc(saved.footer ?? '')}">`)}
    <label class="check"><input type="checkbox" name="showDate" ${saved.showDate === false ? '' : 'checked'}> ${esc(t('exportShowDate'))}</label>
    <label class="check"><input type="checkbox" name="pageNumbers" ${saved.pageNumbers === false ? '' : 'checked'}> ${esc(t('exportPageNumbers'))}</label>
    <div style="grid-column:1/-1" class="row"><button class="btn" type="button" data-close>${esc(t('cancel'))}</button><button class="btn primary" type="submit">${esc(t('export'))}</button></div></form>`, {
    wide: true,
    onMount: (ov, close) => {
      $('#exp-f', ov).onsubmit = async (e) => {
        e.preventDefault();
        const v = formValues(e.target);
        const o = { format: v.format || 'xlsx', headerLang: v.headerLang ?? 'ar', line1: v.line1 ?? '', line2: v.line2 ?? '', footer: v.footer ?? '', showDate: !!v.showDate, pageNumbers: !!v.pageNumbers };
        try {
          localStorage.setItem('att.exportDefaults', JSON.stringify({
            format: o.format, headerLang: o.headerLang, line1: o.line1, footer: o.footer, showDate: o.showDate, pageNumbers: o.pageNumbers,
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
// ---------- infographic helpers: hand-rolled SVG charts (theme-aware, no deps) ----------

/** Tiny trend line with soft area fill. values: number[]. */
export function sparkline(values, { w = 220, h = 38, color = 'var(--accent)', min = null, max = null } = {}) {
  const vals = (values ?? []).map((v) => Number(v) || 0);
  if (vals.length < 2) return `<svg class="spark" viewBox="0 0 ${w} ${h}" width="100%" height="${h}" aria-hidden="true"></svg>`;
  const lo = min ?? Math.min(...vals);
  const hi = max ?? Math.max(...vals);
  const span = hi - lo || 1;
  const pad = 3;
  const pts = vals.map((v, i) => [pad + (i * (w - pad * 2)) / (vals.length - 1), h - pad - ((v - lo) / span) * (h - pad * 2)]);
  const line = pts.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
  return `<svg class="spark" viewBox="0 0 ${w} ${h}" width="100%" height="${h}" preserveAspectRatio="none" aria-hidden="true"><polygon points="${pad},${h} ${line} ${w - pad},${h}" fill="${esc(color)}" opacity="0.13"/><polyline points="${line}" fill="none" stroke="${esc(color)}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round" vector-effect="non-scaling-stroke"/></svg>`;
}

/** Distinct integer axis ticks for small maxima (A-25): never [0, 1, 1]. */
export function integerTicks(max) {
  const top = Math.max(1, Math.ceil(Number(max) || 0));
  if (top <= 2) return Array.from({ length: top + 1 }, (_, i) => i);
  return [0, Math.ceil(top / 2), top];
}

/** Area line chart. points: [{label, v, title?}]. fmt formats axis + tooltip values. */
export function lineChart(points, { h = 170, color = 'var(--accent)', fmt = (v) => String(Math.round(v)), suffix = '' } = {}) {
  if (!points?.length) return `<div class="muted">${esc(t('noData'))}</div>`;
  const w = 560, padL = 36, padR = 12, padT = 12, padB = 26;
  const vals = points.map((p) => Number(p.v) || 0);
  const hi = Math.max(1, Math.ceil(Math.max(...vals) * 1.2));
  const X = (i) => padL + (i * (w - padL - padR)) / Math.max(1, points.length - 1);
  const Y = (v) => padT + (1 - v / hi) * (h - padT - padB);
  const grid = integerTicks(hi).map((v) => {
    const y = Y(v).toFixed(1);
    return `<line x1="${padL}" y1="${y}" x2="${w - padR}" y2="${y}" class="chart-grid"/><text x="${padL - 6}" y="${Number(y) + 3}" class="chart-axis" text-anchor="end">${esc(fmt(v))}${esc(suffix)}</text>`;
  }).join('');
  const pts = points.map((p, i) => `${X(i).toFixed(1)},${Y(Number(p.v) || 0).toFixed(1)}`).join(' ');
  const dots = points.map((p, i) => `<circle cx="${X(i).toFixed(1)}" cy="${Y(Number(p.v) || 0).toFixed(1)}" r="3" fill="${esc(color)}"><title>${esc(p.title ?? p.label)}: ${esc(fmt(Number(p.v) || 0))}${esc(suffix)}</title></circle>`).join('');
  const step = Math.max(1, Math.ceil(points.length / 6));
  const labels = points.map((p, i) => (i % step === 0 || i === points.length - 1) ? `<text x="${X(i).toFixed(1)}" y="${h - 8}" class="chart-axis" text-anchor="middle">${esc(p.label)}</text>` : '').join('');
  return `<svg class="chart" viewBox="0 0 ${w} ${h}" width="100%" role="img">${grid}<polygon points="${padL},${h - padB} ${pts} ${w - padR},${h - padB}" fill="${esc(color)}" opacity="0.11"/><polyline points="${pts}" fill="none" stroke="${esc(color)}" stroke-width="2.4" stroke-linejoin="round" stroke-linecap="round"/>${dots}${labels}</svg>`;
}

/** Stacked vertical bars. days: [{label, title, weekend?, values:{key:n}}], series: [{key,color,label}]. */
export function stackedBars(days, series, { h = 190, max = null } = {}) {
  if (!days?.length) return `<div class="muted">${esc(t('noData'))}</div>`;
  const w = 560, padL = 30, padR = 8, padT = 12, padB = 26;
  const yMax = max ?? Math.max(1, ...days.map((d) => series.reduce((s, x) => s + (Number(d.values?.[x.key]) || 0), 0)));
  const slot = (w - padL - padR) / days.length;
  const bw = Math.min(34, slot * 0.62);
  const Y = (v) => padT + (1 - v / yMax) * (h - padT - padB);
  const grid = integerTicks(yMax).map((v) => {
    const y = Y(v).toFixed(1);
    return `<line x1="${padL}" y1="${y}" x2="${w - padR}" y2="${y}" class="chart-grid"/><text x="${padL - 6}" y="${Number(y) + 3}" class="chart-axis" text-anchor="end">${num(v)}</text>`;
  }).join('');
  const body = days.map((d, i) => {
    const cx = padL + slot * i + slot / 2;
    let acc = 0;
    let rects = '';
    for (const s of series) {
      const v = Number(d.values?.[s.key]) || 0;
      if (!v) continue;
      const y1 = Y(acc + v);
      const y0 = Y(acc);
      rects += `<rect x="${(cx - bw / 2).toFixed(1)}" y="${y1.toFixed(1)}" width="${bw.toFixed(1)}" height="${Math.max(0.8, y0 - y1).toFixed(1)}" rx="1.6" fill="${esc(s.color)}"><title>${esc(d.title ?? d.label)} — ${esc(s.label)}: ${v}</title></rect>`;
      acc += v;
    }
    const shade = d.weekend ? `<rect x="${(padL + slot * i).toFixed(1)}" y="${padT - 4}" width="${slot.toFixed(1)}" height="${h - padT - padB + 4}" class="chart-weekend"/>` : '';
    return `${shade}${rects}<text x="${cx.toFixed(1)}" y="${h - 8}" class="chart-axis" text-anchor="middle">${esc(d.label)}</text>`;
  }).join('');
  return `<svg class="chart" viewBox="0 0 ${w} ${h}" width="100%" role="img">${grid}${body}</svg>`;
}

/** Donut of parts [{value,color,label}] with an HTML centre label. */
export function donutChart(parts, { size = 172, thickness = 24, centerTop = '', centerBottom = '' } = {}) {
  const total = (parts ?? []).reduce((s, p) => s + (Number(p.value) || 0), 0);
  const r = (size - thickness) / 2 - 2;
  const C = 2 * Math.PI * r;
  const c = size / 2;
  let segs = '';
  if (total > 0) {
    let acc = 0;
    for (const p of parts) {
      const v = Number(p.value) || 0;
      if (!v) continue;
      const frac = v / total;
      const len = Math.max(0, frac * C - 2.5);
      segs += `<circle cx="${c}" cy="${c}" r="${r}" fill="none" stroke="${esc(p.color)}" stroke-width="${thickness}" stroke-dasharray="${len.toFixed(1)} ${(C - len).toFixed(1)}" stroke-dashoffset="${(-acc * C).toFixed(1)}" transform="rotate(-90 ${c} ${c})"><title>${esc(p.label)}: ${num(v)} (${Math.round(frac * 100)}%)</title></circle>`;
      acc += frac;
    }
  }
  return `<div class="donut-box" style="width:${size}px;height:${size}px"><svg class="chart" viewBox="0 0 ${size} ${size}" width="${size}" height="${size}" role="img"><circle cx="${c}" cy="${c}" r="${r}" fill="none" stroke="var(--surface-2)" stroke-width="${thickness}"/>${segs}</svg><div class="donut-center"><div class="dc-top num">${esc(centerTop)}</div>${centerBottom ? `<div class="dc-bot">${esc(centerBottom)}</div>` : ''}</div></div>`;
}

/** Circular percentage gauge (0-100) with a centre label. */
export function gaugeRing(pct, { size = 86, thickness = 9, color = 'var(--present)', label = '' } = {}) {
  const p = Math.max(0, Math.min(100, Number(pct) || 0));
  const r = (size - thickness) / 2 - 1;
  const C = 2 * Math.PI * r;
  const c = size / 2;
  return `<div class="gauge-box" style="width:${size}px;height:${size}px"><svg viewBox="0 0 ${size} ${size}" width="${size}" height="${size}" role="img" aria-label="${esc(label)}: ${Math.round(p)}%"><circle cx="${c}" cy="${c}" r="${r}" fill="none" stroke="var(--surface-2)" stroke-width="${thickness}"/><circle cx="${c}" cy="${c}" r="${r}" fill="none" stroke="${esc(color)}" stroke-width="${thickness}" stroke-linecap="round" stroke-dasharray="${((p / 100) * C).toFixed(1)} ${C.toFixed(1)}" transform="rotate(-90 ${c} ${c})"/></svg><div class="gauge-center num">${Math.round(p)}%</div></div>`;
}

/** Shared chart legend row: coloured keys with optional values. */
export function chartLegend(items) {
  return `<div class="legend">${(items ?? []).map((x) => `<span><i style="background:${esc(x.color)}"></i>${esc(x.label)}${x.value != null ? ` <b class="num">${num(x.value)}</b>` : ''}</span>`).join('')}</div>`;
}

/** Single proportion bar split by share — the classic infographic strip. */
export function segbar(parts, label = '') {
  const list = (parts ?? []).filter((p) => (Number(p.value) || 0) > 0);
  const total = list.reduce((s, p) => s + (Number(p.value) || 0), 0);
  if (!total) return `<div class="segbar segbar-empty" role="img" aria-label="${esc(label)}"></div>`;
  return `<div class="segbar" role="img" aria-label="${esc(label)}">${list.map((p) => `<i style="flex:${Number(p.value)} 1 0;background:${esc(p.color)}" title="${esc(p.label)}: ${num(p.value)} (${Math.round((Number(p.value) / total) * 100)}%)"></i>`).join('')}</div>`;
}

export const head = (title, crumb, actions = '', desc = '') => `<div class="page-head"><div class="crumbs">${/^\s*<a\s/i.test(String(crumb)) ? crumb : esc(crumb)}</div><div class="row" style="justify-content:space-between;margin-bottom:0"><h1 style="margin:0">${esc(title)}</h1><div class="row">${actions}</div></div></div>${desc ? `<p class="page-desc">${esc(desc)}</p>` : ''}`;
export const parseHash = () => {
  const h = location.hash.replace(/^#/, '') || '/dashboard';
  const [path, query = ''] = h.split('?');
  return { path, parts: path.split('/').filter(Boolean), query: Object.fromEntries(new URLSearchParams(query)) };
};
