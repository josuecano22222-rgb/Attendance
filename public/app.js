import { S, $, $$, t, esc, norm, get, put, post, toast, fail, modal, formValues, opts, field, empty, head, parseHash, refresh, pick, empName, statusText } from './core.js';
import { pageDashboard, pageEmployees, pageEmployeeProfile, pageDepartments, pageSimpleMaster } from './pages-people.js';
import { pageAttendance, pageTool, pageMonthly, pageDailyAttendance } from './pages-attendance.js';
import { enhanceTables } from './tables.js';
import { pageLeaveList, pageLeaveNew, pageLedger, pageBulk, pagePolicies, pageLeaveTypes, pageBlock } from './pages-leave.js';

const NAV = [
  { group: 'attendance', items: [['dashboard', '#/dashboard', '◧'], ['attendance', '#/attendance', '▦'], ['attendanceTool', '#/attendance-tool', '✓'], ['dailyAttendance', '#/attendance/daily', '◷'], ['monthlySheet', '#/reports/monthly', '▤']] },
  { group: 'leave', items: [['leaveApplications', '#/leave', '✉'], ['newApplication', '#/leave/new', '＋'], ['ledger', '#/leave/ledger', '≡'], ['bulkAllocation', '#/leave/bulk', '⊞'], ['policies', '#/leave/policies', '§'], ['leaveTypes', '#/leave/types', '◔'], ['blockList', '#/leave/block', '⊘']] },
  { group: 'employees', items: [['employees', '#/employees', '☺'], ['departments', '#/org/departments', '⌂'], ['branches', '#/org/branches', '⚑'], ['designations', '#/org/designations', '★']] },
  { group: 'settings', items: [['settings', '#/settings', '⚙']] },
];
const GROUP_LABEL = { attendance: 'attendance', leave: 'leave', employees: 'employees', settings: 'settings' };

function applyLook() {
  document.documentElement.lang = S.lang;
  document.documentElement.dir = S.lang === 'ar' ? 'rtl' : 'ltr';
  document.body.classList.toggle('compact', S.settings.density === 'compact');
  document.documentElement.style.setProperty('--accent', S.settings.accent || '#2563eb');
  document.documentElement.dataset.theme = S.settings.theme === 'dark' ? 'dark' : S.settings.theme === 'auto' ? 'auto' : 'light';
}

function renderShell() {
  applyLook();
  $('#app').innerHTML = `
    <div class="shell" id="shell">
      <aside class="side" aria-label="Main">
        <div class="brand"><span class="logo">A</span><span class="txt">${esc(t('appName'))}</span></div>
        <nav class="nav">
          ${NAV.map((g) => `<div class="nav-label">${esc(t(GROUP_LABEL[g.group]))}</div>` +
            g.items.map(([k, href, ico]) => `<a href="${href}" data-href="${href}"><span class="ico" aria-hidden="true">${ico}</span><span class="nav-text">${esc(t(k))}</span></a>`).join('')).join('')}
        </nav>
      </aside>
      <div class="main">
        <div class="topbar">
          <button class="btn ghost" id="collapse" aria-label="${esc(t('toggleSidebar'))}">☰</button>
          <button class="search-btn" id="palette-btn"><span aria-hidden="true">⌕</span><span>${esc(t('search'))}</span></button>
          <span class="grow"></span>
          <button class="btn ghost" id="notif-btn" aria-label="${esc(t('notifications'))}">🔔 <span id="notif-count" class="chip st-err" hidden></span></button>
          <button class="btn" id="lang-btn">${S.lang === 'ar' ? 'English' : 'العربية'}</button>
          <button class="btn" id="theme-btn" aria-label="${esc(t('theme'))}">${S.settings.theme === 'dark' ? '☀' : '☾'}</button>
        </div>
        <main id="main" tabindex="-1"></main>
      </div>
    </div>
    <div class="toasts" id="toasts" aria-live="polite"></div>`;
  $('#collapse').onclick = () => $('#shell').classList.toggle('collapsed');
  $('#palette-btn').onclick = openPalette;
  $('#lang-btn').onclick = () => saveSettings({ language: S.lang === 'ar' ? 'en' : 'ar' });
  $('#theme-btn').onclick = () => saveSettings({ theme: S.settings.theme === 'dark' ? 'light' : 'dark' });
  $('#notif-btn').onclick = showNotifications;
  loadNotifCount();
}

async function loadNotifCount() {
  try {
    const list = await get('/notifications');
    const unread = list.filter((n) => !n.is_read).length;
    const el = $('#notif-count');
    if (el) { el.hidden = unread === 0; el.textContent = String(unread); }
  } catch { /* badge is optional */ }
}

async function showNotifications() {
  const list = await get('/notifications');
  const body = list.length
    ? `<ul style="list-style:none;padding:0;margin:0">${list.map((n) => `<li class="card" style="margin-bottom:8px;${n.is_read ? 'opacity:.65' : ''}"><div style="font-weight:600">${esc(n.title)}</div><div class="muted small" style="white-space:pre-line">${esc(n.body)}</div><div class="muted small">${esc(n.created_at)}</div></li>`).join('')}</ul>`
    : empty(t('noData'));
  modal(t('notifications'), body, {
    wide: true,
    footer: list.some((n) => !n.is_read) ? `<button class="btn primary" id="mark-all-read">${esc(t('markAllRead'))}</button>` : '',
    onMount: (ov, close) => {
      ov.querySelector('#mark-all-read')?.addEventListener('click', async () => {
        try { await post('/notifications/read-all', {}); toast(t('markAllRead') + ' ✓'); close(); loadNotifCount(); } catch (e) { fail(e); }
      });
    },
  });
}

async function saveSettings(patch) {
  try {
    S.settings = await put('/settings', patch);
    S.lang = S.settings.language === 'ar' ? 'ar' : 'en';
    S.meta = await get('/meta');
    renderShell();
    route();
  } catch (e) { fail(e); }
}

// ---------- settings ----------
async function pageSettings(m) {
  const s = S.settings;
  const wo = JSON.parse(s.weekly_off || '[0,6]');
  const flag = (name, val, label) => `<label class="check"><input type="checkbox" name="${name}" ${val === '1' ? 'checked' : ''}> ${esc(label)}</label>`;
  const outbox = await get('/outbox');
  m.innerHTML = head(t('settings'), t('organization')) +
    `<form id="sf" class="grid" style="gap:14px">
      <section class="card"><h2>${esc(t('general'))}</h2><div class="form-grid">
        ${field(t('companyName'), `<input name="companyName" value="${esc(s.company_name)}">`)}
        ${field(t('timezone'), `<input name="timezone" list="tzlist" value="${esc(s.timezone)}"><datalist id="tzlist">${['Europe/Amsterdam', 'UTC', 'Africa/Cairo', 'Asia/Dubai', 'Asia/Riyadh', 'Europe/London', 'America/New_York'].map((z) => `<option value="${z}">`).join('')}</datalist>`)}
        ${field(t('employeeSeriesPrefix'), `<input name="employeeSeriesPrefix" value="${esc(s.employee_series_prefix)}">`)}
        ${field(t('language'), `<select name="language">${opts([{ v: 'en', l: 'English' }, { v: 'ar', l: 'العربية' }], 'v', (r) => r.l, s.language)}</select>`)}
        ${field(t('theme'), `<select name="theme">${opts([{ v: 'light', l: t('themeLight') }, { v: 'dark', l: t('themeDark') }, { v: 'auto', l: t('themeAuto') }], 'v', (r) => r.l, s.theme)}</select>`)}
        ${field(t('accent'), `<input type="color" name="accent" value="${esc(s.accent)}">`)}
        ${field(t('density'), `<select name="density">${opts([{ v: 'comfortable', l: t('comfortable') }, { v: 'compact', l: t('compact') }], 'v', (r) => r.l, s.density)}</select>`)}
      </div>
      <fieldset style="border:none;padding:0;margin-top:12px"><legend class="muted small">${esc(t('weeklyOffs'))}</legend><div class="row">${[0, 1, 2, 3, 4, 5, 6].map((d) => `<label class="check"><input type="checkbox" class="wo" value="${d}" ${wo.includes(d) ? 'checked' : ''}> ${esc(t('weekdayNames').split(',')[d])}</label>`).join('')}</div></fieldset></section>
      <section class="card"><h2>${esc(t('attendanceRules'))}</h2><div class="form-grid">
        ${field(t('backdatedDays'), `<input type="number" min="0" name="attendanceBackdatedDays" value="${esc(s.attendance_backdated_days)}">`)}
        ${flag('attendanceFutureAllowed', s.attendance_future_allowed, t('futureAllowed'))}
      </div></section>
      <section class="card"><h2>${esc(t('leaveRules'))}</h2><div class="form-grid">
        ${flag('leaveProhibitSelfApproval', s.leave_prohibit_self_approval, t('prohibitSelf'))}
        ${flag('leaveApproverRequired', s.leave_approver_required, t('approverRequired'))}
        ${field(t('leaveBackdated'), `<input type="number" min="0" name="leaveBackdatedDays" value="${esc(s.leave_backdated_days)}">`)}
      </div></section>
      <div class="row"><button class="btn primary" type="submit">${esc(t('save'))}</button></div>
    </form>
    <section class="card danger-zone" style="margin-top:14px"><h2>${esc(t('databaseSettings'))}</h2>
      <p class="muted">${esc(t('resetDatabaseWarning'))}</p>
      <div class="row"><button class="btn danger" type="button" id="reset-db">${esc(t('resetDatabase'))}</button></div>
    </section>
    <section class="card" style="margin-top:14px"><h2>${esc(t('emailOutbox'))}</h2>${outbox.length ? `<div class="table-wrap" style="border:none"><table><tbody>${outbox.map((o) => `<tr><td class="small num">${esc(String(o.created_at).slice(0, 16).replace('T', ' '))}</td><td>${esc(o.subject)}</td><td class="small">${esc(o.to_address || '—')}</td><td><span class="chip st-warn">${esc(o.status)}</span></td></tr>`).join('')}</tbody></table></div>` : `<div class="muted">${esc(t('noData'))}</div>`}</section>`;
  $('#sf').onsubmit = async (e) => {
    e.preventDefault();
    const v = formValues(e.target);
    const body = {
      companyName: v.companyName ?? '', timezone: v.timezone, language: v.language, theme: v.theme, accent: v.accent, density: v.density,
      employeeSeriesPrefix: v.employeeSeriesPrefix ?? '',
      weeklyOff: $$('.wo', e.target).filter((x) => x.checked).map((x) => Number(x.value)),
      attendanceBackdatedDays: v.attendanceBackdatedDays ?? '',
      attendanceFutureAllowed: !!v.attendanceFutureAllowed,
      leaveProhibitSelfApproval: !!v.leaveProhibitSelfApproval,
      leaveApproverRequired: !!v.leaveApproverRequired,
      leaveBackdatedDays: v.leaveBackdatedDays ?? '',
    };
    await saveSettings(body);
    toast(t('savedOk'));
  };
  $('#reset-db').onclick = () => modal(t('resetDatabase'), `
    <p>${esc(t('resetDatabaseWarning'))}</p>
    <label class="field"><span>${esc(t('typeToConfirmReset'))}</span><input id="reset-confirm" autocomplete="off" autocapitalize="characters" placeholder="DELETE"></label>
    <div class="row" style="margin-top:12px"><button class="btn danger" id="reset-go" disabled>${esc(t('resetDatabaseGo'))}</button><button class="btn" type="button" data-close>${esc(t('cancel'))}</button></div>`, {
    onMount: (ov, close) => {
      const input = $('#reset-confirm', ov);
      const go = $('#reset-go', ov);
      input.addEventListener('input', () => { go.disabled = input.value.trim() !== 'DELETE'; });
      input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !go.disabled) go.click(); });
      go.onclick = async () => {
        go.disabled = true;
        try {
          await post('/settings/reset-database', { confirmation: input.value.trim() });
          close();
          toast(t('databaseReset') + ' ✓');
          location.reload();
        } catch (e) { fail(e); go.disabled = false; }
      };
      input.focus();
    },
  });
}

// ---------- Ctrl+K palette ----------
function openPalette() {
  const pages = NAV.flatMap((g) => g.items).map(([k, href]) => ({ label: t(k), href }));
  const html = `<input class="palette-input" id="pq" placeholder="${esc(t('search'))}" aria-label="${esc(t('search'))}"><div class="palette-list" id="pl" role="listbox" style="margin-top:8px;max-height:360px;overflow:auto"></div>`;
  modal(t('search'), html, {
    wide: true,
    onMount: (ov, close) => {
      const list = $('#pl', ov);
      let items = [];
      let idx = 0;
      const draw = () => {
        list.innerHTML = items.map((it, i) => `<button role="option" aria-selected="${i === idx}" class="${i === idx ? 'active' : ''}" data-i="${i}"><span>${esc(it.label)}</span><span class="muted small">${esc(it.sub ?? '')}</span></button>`).join('')
          || `<div class="muted" style="padding:8px">${esc(t('nothingFound'))}</div>`;
      };
      const go = (it) => { if (!it) return; close(); location.hash = it.href; };
      const update = async () => {
        const q = norm($('#pq', ov).value.trim());
        const pageHits = pages.filter((p) => !q || norm(p.label).includes(q)).map((p) => ({ label: p.label, href: p.href }));
        let people = [];
        if (q) {
          const r = await get('/employees?' + new URLSearchParams({ q: $('#pq', ov).value.trim() }).toString());
          people = r.rows.slice(0, 8).map((e) => ({ label: empName(e), href: `#/employees/${e.id}`, sub: e.employee_number }));
        }
        items = [...pageHits, ...people];
        idx = 0;
        draw();
      };
      $('#pq', ov).addEventListener('input', update);
      $('#pq', ov).addEventListener('keydown', (e) => {
        if (e.key === 'ArrowDown') { idx = Math.min(items.length - 1, idx + 1); draw(); e.preventDefault(); }
        if (e.key === 'ArrowUp') { idx = Math.max(0, idx - 1); draw(); e.preventDefault(); }
        if (e.key === 'Enter') go(items[idx]);
      });
      list.addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) go(items[Number(b.dataset.i)]); });
      update();
    },
  });
}

// ---------- router ----------
function resolve([a, b, c]) {
  if (!a || a === 'dashboard') return pageDashboard;
  if (a === 'attendance' && !b) return pageAttendance;
  if (a === 'attendance' && b === 'daily') return pageDailyAttendance;
  if (a === 'attendance-tool') return pageTool;
  if (a === 'reports' && b === 'monthly') return pageMonthly;
  if (a === 'leave') {
    const map = { new: pageLeaveNew, ledger: pageLedger, bulk: pageBulk, policies: pagePolicies, types: pageLeaveTypes, block: pageBlock };
    if (!b) return pageLeaveList;
    return map[b] ?? null;
  }
  if (a === 'employees' && !b) return pageEmployees;
  if (a === 'employees' && b) return (m, q) => pageEmployeeProfile(m, b, c);
  if (a === 'org') {
    const map = { departments: pageDepartments, branches: pageSimpleMaster('branches'), designations: pageSimpleMaster('designations') };
    return map[b] ?? null;
  }
  if (a === 'settings') return pageSettings;
  return null;
}

async function route() {
  const { parts, query } = parseHash();
  const main = $('#main');
  if (!main) return;
  const href = '#/' + parts.join('/');
  $$('.nav a').forEach((a) => a.removeAttribute('aria-current'));
  const current = $$('.nav a').find((a) => a.dataset.href === href) ?? $$('.nav a').find((a) => a.dataset.href === '#/' + parts[0]);
  current?.setAttribute('aria-current', 'page');
  main.innerHTML = `<div class="muted">${S.lang === 'ar' ? 'جارٍ التحميل…' : 'Loading…'}</div>`;
  try {
    S.meta = await get('/meta');
    const handler = resolve(parts);
    if (!handler) { main.innerHTML = empty(t('pageNotFound')); return; }
    await handler(main, query, parts);
    enhanceTables(main);
  } catch (e) {
    main.innerHTML = `<div class="notice err" role="alert">${esc(e.message)}</div>`;
  }
  loadNotifCount();
}

async function boot() {
  S.settings = await get('/settings');
  S.lang = S.settings.language === 'ar' ? 'ar' : 'en';
  renderShell();
  window.addEventListener('hashchange', route);
  window.addEventListener('app:refresh', route);
  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); openPalette(); }
  });
  await route();
}
boot().catch((e) => { document.body.innerHTML = `<div class="notice err" style="margin:24px">${esc(e.message)}</div>`; });
