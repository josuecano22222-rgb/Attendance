import { S, $, $$, t, esc, norm, get, put, post, toast, fail, modal, formValues, opts, field, empty, head, parseHash, refresh, pick, empName, statusText, ic, fmtDateTime, crumbLink, ensureApiToken, syncDateLabels } from './core.js';
import { mountIcons } from './icons.js';
import { pageDashboard, pageEmployees, pageEmployeeProfile, pageDepartments } from './pages-people.js';
import { pageAttendance, pageTool, pageMonthly, pageDailyAttendance } from './pages-attendance.js';
import { enhanceTables } from './tables.js';
import { pageLeaveList, pageLeaveNew, pageLedger, pageBulk, pagePolicies, pageLeaveTypes, pageBlock } from './pages-leave.js';

const NAV = [
  { group: 'attendance', items: [['dashboard', '#/dashboard', 'dashboard'], ['attendance', '#/attendance', 'clipboard'], ['attendanceTool', '#/attendance-tool', 'calendar-check'], ['dailyAttendance', '#/attendance/daily', 'clock-check'], ['monthlySheet', '#/reports/monthly', 'calendar-grid']] },
  { group: 'leave', items: [['leaveApplications', '#/leave', 'inbox'], ['newApplication', '#/leave/new', 'file-plus'], ['ledger', '#/leave/ledger', 'book'], ['bulkAllocation', '#/leave/bulk', 'layers'], ['policies', '#/leave/policies', 'shield'], ['leaveTypes', '#/leave/types', 'tag'], ['blockList', '#/leave/block', 'ban']] },
  { group: 'employees', items: [['employees', '#/employees', 'users'], ['departments', '#/org/departments', 'building']] },
  { group: 'settings', items: [['settings', '#/settings', 'sliders']] },
];
const GROUP_LABEL = { attendance: 'attendance', leave: 'leave', employees: 'employees', settings: 'settings' };
// Every tab in its default order; the sidebar preferences (hide / show / reorder) are per device.
const NAV_ITEMS = NAV.flatMap((g) => g.items.map(([key, href, ico]) => ({ key, href, ico, group: g.group })));
const NAV_KEY = 'att.sideNav';

function readNavPrefs() {
  try {
    const raw = JSON.parse(localStorage.getItem(NAV_KEY) || '{}');
    const known = new Set(NAV_ITEMS.map((x) => x.key));
    return {
      hidden: Array.isArray(raw.hidden) ? [...new Set(raw.hidden.filter((k) => known.has(k)))] : [],
      order: Array.isArray(raw.order) ? [...new Set(raw.order.filter((k) => known.has(k)))] : [],
      startRail: raw.startRail === true,
    };
  } catch { return { hidden: [], order: [], startRail: false }; }
}
function writeNavPrefs(prefs) {
  try { localStorage.setItem(NAV_KEY, JSON.stringify(prefs)); } catch { /* storage unavailable */ }
}
/** Items in the saved order (unknown/new tabs are appended in their default place). */
function orderedNavItems(prefs = readNavPrefs()) {
  const byKey = new Map(NAV_ITEMS.map((x) => [x.key, x]));
  const items = prefs.order.map((k) => byKey.get(k)).filter(Boolean);
  const seen = new Set(items.map((x) => x.key));
  for (const x of NAV_ITEMS) if (!seen.has(x.key)) items.push(x);
  return items;
}
/** Sidebar markup for the current preferences: hidden tabs are left out, groups stay labelled. */
function navHtml() {
  const prefs = readNavPrefs();
  const hidden = new Set(prefs.hidden);
  const visible = orderedNavItems(prefs).filter((x) => !hidden.has(x.key));
  let out = '';
  const labelled = new Set();
  for (const it of visible) {
    if (!labelled.has(it.group)) {
      labelled.add(it.group);
      out += `<div class="nav-label">${esc(t(GROUP_LABEL[it.group]))}</div>`;
    }
    out += `<a href="${it.href}" data-href="${it.href}" aria-label="${esc(t(it.key))}" data-tip="${esc(t(it.key))}" data-tip-pos="side"><span class="ico" aria-hidden="true">${ic(it.ico)}</span><span class="nav-text">${esc(t(it.key))}</span></a>`;
  }
  return out;
}
/** Redraws the sidebar in place (used by the Sidebar settings card). */
function renderNav() {
  const nav = $('.nav');
  if (nav) nav.innerHTML = navHtml();
}

function applyLook() {
  document.documentElement.lang = S.lang;
  document.documentElement.dir = S.lang === 'ar' ? 'rtl' : 'ltr';
  document.body.classList.toggle('compact', S.settings.density === 'compact');
  document.documentElement.dataset.theme = S.settings.theme === 'dark' ? 'dark' : S.settings.theme === 'auto' ? 'auto' : 'light';
  const darkNow = S.settings.theme === 'dark' || (S.settings.theme === 'auto' && window.matchMedia('(prefers-color-scheme: dark)').matches);
  if (darkNow) document.documentElement.style.removeProperty('--accent');
  else document.documentElement.style.setProperty('--accent', S.settings.accent || '#2563eb');
}

function renderShell() {
  applyLook();
  let rail = window.innerWidth < 1100 || readNavPrefs().startRail; // labelled sidebar on wide screens, rail on narrow
  try { const savedSide = localStorage.getItem('att.side'); if (savedSide) rail = savedSide !== 'full'; } catch { /* storage unavailable */ }
  $('#app').innerHTML = `
    <div class="shell${rail ? ' collapsed' : ''}" id="shell">
      <aside class="side" aria-label="Main">
        <div class="brand"><img class="brand-ic" src="/icon.png" alt="" width="38" height="38"><span class="txt">${esc(t('appName'))}</span></div>
        <nav class="nav" aria-label="${esc(t('appName'))}">${navHtml()}</nav>
      </aside>
      <div class="main">
        <div class="topbar">
          <button class="btn ghost icon-btn" id="collapse" aria-label="${esc(t('toggleSidebar'))}" data-tip="${esc(t('toggleSidebar'))}">${ic('panel')}</button>
          <button class="btn ghost icon-btn" id="palette-btn" aria-label="${esc(t('search'))}" data-tip="${esc(t('search'))} · Ctrl+K">${ic('search')}</button>
          <span class="grow"></span>
          <button class="btn ghost icon-btn" id="notif-btn" aria-label="${esc(t('notifications'))}" data-tip="${esc(t('notifications'))}">${ic('bell')}<span id="notif-count" class="chip st-err" hidden></span></button>
          <button class="btn ghost icon-btn" id="lang-btn" aria-label="${esc(t('language'))}" data-tip="${esc(t('language'))}">${ic('globe')}</button>
          <button class="btn ghost icon-btn" id="theme-btn" aria-label="${esc(t('theme'))}" data-tip="${esc(t('theme'))}">${ic(S.settings.theme === 'dark' ? 'sun' : 'moon')}</button>
          ${S.auth?.authenticated ? `<button class="btn ghost icon-btn" id="logout-btn" aria-label="${esc(t('signOut'))}" data-tip="${esc(t('signOut'))}">${ic('logout')}</button>` : ''}
        </div>
        <main id="main" tabindex="-1"></main>
      </div>
    </div>
    <div class="toasts" id="toasts" aria-live="polite"></div>`;
  $('#collapse').onclick = () => {
    const shell = $('#shell');
    shell.classList.toggle('collapsed');
    try { localStorage.setItem('att.side', shell.classList.contains('collapsed') ? 'rail' : 'full'); } catch { /* storage unavailable */ }
  };
  $('#palette-btn').onclick = openPalette;
  $('#lang-btn').onclick = () => saveSettings({ language: S.lang === 'ar' ? 'en' : 'ar' });
  $('#theme-btn').onclick = () => saveSettings({ theme: S.settings.theme === 'dark' ? 'light' : 'dark' });
  $('#logout-btn')?.addEventListener('click', async () => { try { await post('/auth/logout', {}); } catch { /* session may already be gone */ } location.reload(); });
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
    ? `<ul style="list-style:none;padding:0;margin:0">${list.map((n) => `<li class="card" style="margin-bottom:8px;${n.is_read ? 'opacity:.65' : ''}"><div style="font-weight:600">${esc(n.title)}</div><div class="muted small" style="white-space:pre-line">${esc(n.body)}</div><div class="muted small">${esc(fmtDateTime(n.created_at))}</div></li>`).join('')}</ul>`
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
  const isAdmin = S.auth?.user?.role === 'admin';
  const users = isAdmin ? await get('/users').catch(() => []) : [];
  m.innerHTML = head(t('settings'), crumbLink(t('settings'), '#/settings')) +
    `<form id="sf" class="grid" style="gap:14px">
      ${!isAdmin ? `<p class="notice">${esc(t('settingsAdminOnly'))}</p>` : ''}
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
        ${field(t('trackingStartsOn'), `<input type="date" name="attendanceTrackingStart" value="${esc(s.attendance_tracking_start ?? '')}">`)}
        ${flag('attendanceFutureAllowed', s.attendance_future_allowed, t('futureAllowed'))}
      </div></section>
      <section class="card"><h2>${esc(t('leaveRules'))}</h2><div class="form-grid">
        ${flag('leaveProhibitSelfApproval', s.leave_prohibit_self_approval, t('prohibitSelf'))}
        ${flag('leaveApproverRequired', s.leave_approver_required, t('approverRequired'))}
        ${field(t('leaveBackdated'), `<input type="number" min="0" name="leaveBackdatedDays" value="${esc(s.leave_backdated_days)}">`)}
        ${field(t('leaveYearStart'), `<input name="leaveYearStart" maxlength="5" placeholder="01-01" value="${esc(s.leave_year_start ?? '01-01')}">`)}
      </div></section>
      <div class="row"><button class="btn primary" type="submit">${esc(t('save'))}</button></div>
    </form>
    <section class="card" id="side-card" style="margin-top:14px">
      <div class="row" style="justify-content:space-between;align-items:flex-start">
        <div><h2 style="margin:0">${esc(t('sidebarSettings'))}</h2><p class="muted small" style="margin:4px 0 0">${esc(t('sidebarHint'))}</p></div>
        <button class="btn sm" type="button" id="side-reset">${ic('refresh')} ${esc(t('sidebarReset'))}</button>
      </div>
      <div id="side-list" class="sideprefs" style="margin-top:10px"></div>
      <label class="check" style="margin-top:12px"><input type="checkbox" id="side-startrail" ${readNavPrefs().startRail ? 'checked' : ''}> ${esc(t('sidebarStartCollapsed'))}</label>
      <p class="muted small" style="margin:6px 0 0">${esc(t('sidebarHiddenNote'))}</p>
    </section>
    ${isAdmin ? `<section class="card" style="margin-top:14px"><h2>${esc(t('usersTitle'))}</h2>
      ${users.length ? `<div class="table-wrap" style="border:none"><table><tbody>
        ${users.map((u) => `<tr><td><strong>${esc(u.username)}</strong></td><td>${esc(t(u.role === 'admin' ? 'roleAdmin' : u.role === 'manager' ? 'roleManager' : 'roleViewer'))}</td><td>${esc(S.meta.employees.find((e) => e.id === u.employeeId) ? empName(S.meta.employees.find((e) => e.id === u.employeeId)) : '—')}</td><td>${u.active ? `<span class="chip st-ok">${esc(t('active'))}</span>` : `<span class="chip st-neutral">${esc(t('inactive'))}</span>`}</td><td><button type="button" class="btn sm" data-user-toggle="${u.id}" data-user-active="${u.active ? '1' : '0'}">${esc(u.active ? t('deactivate') : t('reactivate'))}</button></td></tr>`).join('')}
      </tbody></table></div>` : `<div class="muted">${esc(t('noData'))}</div>`}
      <form id="user-add" class="row" style="margin-top:10px;align-items:flex-end">
        ${field(t('username'), `<input name="username" required autocomplete="username">`)}
        ${field(t('password'), `<input name="password" type="password" required minlength="8" autocomplete="new-password">`)}
        ${field(t('role'), `<select name="role">${opts([{ v: 'viewer', l: t('roleViewer') }, { v: 'manager', l: t('roleManager') }, { v: 'admin', l: t('roleAdmin') }], 'v', (r) => r.l, 'viewer')}</select>`)}
        ${field(t('linkedEmployee'), `<select name="employeeId"><option value="">—</option>${opts(S.meta.employees, 'id', (r) => empName(r), '')}</select>`)}
        <button class="btn primary" type="submit">${esc(t('addUser'))}</button>
      </form>
    </section>` : ''}
    <section class="card danger-zone" style="margin-top:14px"><h2>${esc(t('databaseSettings'))}</h2>
      ${!isAdmin ? `<p class="muted small">${esc(t('databaseAdminOnly'))}</p>` : ''}
      <div class="row" ${isAdmin ? '' : 'hidden'}>
        <button class="btn" type="button" id="backup-db">${ic('database')} ${esc(t('backupDatabase'))}</button>
        <label class="btn" for="restore-file">${ic('upload')} ${esc(t('restoreDatabase'))}</label>
        <input type="file" id="restore-file" accept=".sqlite,.db" hidden>
        <span class="muted small" id="restore-name"></span>
        <button class="btn danger" type="button" id="restore-go" disabled>${esc(t('restoreDatabase'))}</button>
      </div>
      <p class="muted small" ${isAdmin ? '' : 'hidden'}>${esc(t('restoreWarning'))}</p>
      <p class="muted" style="margin-top:14px" ${isAdmin ? '' : 'hidden'}>${esc(t('resetDatabaseWarning'))}</p>
      <div class="row" ${isAdmin ? '' : 'hidden'}><button class="btn danger" type="button" id="reset-db">${esc(t('resetDatabase'))}</button></div>
    </section>
    <section class="card" style="margin-top:14px"><h2>${esc(t('emailOutbox'))}</h2><p class="muted small">${esc(t('emailNotSent'))}</p>${outbox.length ? `<div class="table-wrap" style="border:none"><table><tbody>${outbox.map((o) => `<tr><td class="small num">${esc(fmtDateTime(o.created_at))}</td><td>${esc(o.subject)}</td><td class="small">${esc(o.to_address || '—')}</td><td><span class="chip st-warn">${esc(o.status === 'Queued' ? t('queuedNotSent') : o.status)}</span></td></tr>`).join('')}</tbody></table></div>` : `<div class="muted">${esc(t('noData'))}</div>`}</section>`;
  // ---- Sidebar preferences: hide/show + reorder (stored per device) ----
  const sideList = $('#side-list', m);
  const drawSidePrefs = () => {
    if (!sideList) return;
    const prefs = readNavPrefs();
    const hidden = new Set(prefs.hidden);
    const items = orderedNavItems(prefs);
    sideList.innerHTML = items.map((it, i) => `<div class="sidepref" data-key="${esc(it.key)}" draggable="true">
        <span class="sp-drag" aria-hidden="true" data-tip="${esc(t('sidebarDragHint'))}">${ic('dots')}</span>
        <label class="check"><input type="checkbox" class="sp-show" data-key="${esc(it.key)}" ${hidden.has(it.key) ? '' : 'checked'} aria-label="${esc(t('sidebarShow'))}: ${esc(t(it.key))}"></label>
        <span class="sp-ico" aria-hidden="true">${ic(it.ico)}</span>
        <span class="sp-name${hidden.has(it.key) ? ' sp-hidden' : ''}">${esc(t(it.key))}</span>
        <span class="sp-group muted small">${esc(t(GROUP_LABEL[it.group]))}</span>
        <button type="button" class="btn sm icon-only" data-move="-1" data-key="${esc(it.key)}" ${i === 0 ? 'disabled' : ''} aria-label="${esc(t('sidebarMoveUp'))}" data-tip="${esc(t('sidebarMoveUp'))}">${ic('chev-l')}</button>
        <button type="button" class="btn sm icon-only" data-move="1" data-key="${esc(it.key)}" ${i === items.length - 1 ? 'disabled' : ''} aria-label="${esc(t('sidebarMoveDown'))}" data-tip="${esc(t('sidebarMoveDown'))}">${ic('chev-r')}</button>
      </div>`).join('');
  };
  const applySidePrefs = (prefs) => {
    writeNavPrefs({ startRail: readNavPrefs().startRail, ...prefs });
    renderNav();
    drawSidePrefs();
    const { parts } = parseHash();
    const href = '#/' + parts.join('/');
    $$('.nav a').forEach((a) => a.removeAttribute('aria-current'));
    const cur = $$('.nav a').find((a) => a.dataset.href === href) ?? $$('.nav a').find((a) => a.dataset.href === '#/' + parts[0]);
    cur?.setAttribute('aria-current', 'page');
  };
  sideList?.addEventListener('change', (e) => {
    const box = e.target.closest('.sp-show');
    if (!box) return;
    const key = box.dataset.key;
    const prefs = readNavPrefs();
    const hidden = new Set(prefs.hidden);
    if (box.checked) hidden.delete(key); else hidden.add(key);
    applySidePrefs({ hidden: [...hidden], order: orderedNavItems(prefs).map((x) => x.key) });
  });
  sideList?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-move]');
    if (!btn) return;
    const prefs = readNavPrefs();
    const items = orderedNavItems(prefs);
    const i = items.findIndex((x) => x.key === btn.dataset.key);
    const j = i + Number(btn.dataset.move);
    if (i < 0 || j < 0 || j >= items.length) return;
    [items[i], items[j]] = [items[j], items[i]];
    applySidePrefs({ hidden: prefs.hidden, order: items.map((x) => x.key) });
  });
  $('#side-reset')?.addEventListener('click', () => {
    applySidePrefs({ hidden: [], order: [], startRail: false });
    const rb = $('#side-startrail', m);
    if (rb) rb.checked = false;
    toast(t('sidebarResetDone'));
  });
  $('#side-startrail')?.addEventListener('change', (e) => {
    const prefs = readNavPrefs();
    writeNavPrefs({ hidden: prefs.hidden, order: prefs.order, startRail: e.target.checked });
  });
  // Drag-to-reorder: drag a row onto another to move it there (pointer + keyboard both work).
  let dragKey = null;
  sideList?.addEventListener('dragstart', (e) => {
    const row = e.target.closest('.sidepref');
    if (!row) return;
    dragKey = row.dataset.key;
    e.dataTransfer?.setData('text/plain', dragKey);
    if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move';
    row.classList.add('sp-dragging');
  });
  sideList?.addEventListener('dragend', (e) => { dragKey = null; e.target.closest?.('.sidepref')?.classList.remove('sp-dragging'); sideList.querySelectorAll('.sp-over').forEach((x) => x.classList.remove('sp-over')); });
  sideList?.addEventListener('dragover', (e) => {
    const row = e.target.closest('.sidepref');
    if (!row || !dragKey || row.dataset.key === dragKey) return;
    e.preventDefault();
    row.classList.add('sp-over');
  });
  sideList?.addEventListener('dragleave', (e) => { e.target.closest?.('.sidepref')?.classList.remove('sp-over'); });
  sideList?.addEventListener('drop', (e) => {
    const row = e.target.closest('.sidepref');
    if (!row || !dragKey) return;
    e.preventDefault();
    const prefs = readNavPrefs();
    const items = orderedNavItems(prefs);
    const from = items.findIndex((x) => x.key === dragKey);
    const to = items.findIndex((x) => x.key === row.dataset.key);
    if (from < 0 || to < 0 || from === to) return;
    const [moved] = items.splice(from, 1);
    items.splice(to, 0, moved);
    applySidePrefs({ hidden: prefs.hidden, order: items.map((x) => x.key) });
  });
  drawSidePrefs();
  $('#sf').onsubmit = async (e) => {
    e.preventDefault();
    const v = formValues(e.target);
    const body = {
      companyName: v.companyName ?? '', timezone: v.timezone, language: v.language, theme: v.theme, accent: v.accent, density: v.density,
      employeeSeriesPrefix: v.employeeSeriesPrefix ?? '',
      weeklyOff: $$('.wo', e.target).filter((x) => x.checked).map((x) => Number(x.value)),
      attendanceBackdatedDays: v.attendanceBackdatedDays ?? '',
      attendanceTrackingStart: v.attendanceTrackingStart ?? '',
      attendanceFutureAllowed: !!v.attendanceFutureAllowed,
      leaveProhibitSelfApproval: !!v.leaveProhibitSelfApproval,
      leaveApproverRequired: !!v.leaveApproverRequired,
      leaveBackdatedDays: v.leaveBackdatedDays ?? '',
      leaveYearStart: v.leaveYearStart ?? '01-01',
    };
    await saveSettings(body);
    toast(t('savedOk'));
  };
  if (isAdmin) {
    $$('[data-user-toggle]', m).forEach((b) => {
      b.onclick = async () => {
        try { await put('/users/' + b.dataset.userToggle, { active: b.dataset.userActive !== '1' }); toast(t('save') + ' ✓'); refresh(); }
        catch (err) { fail(err); }
      };
    });
    $('#user-add')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const v = formValues(e.target);
      try {
        await post('/users', { username: v.username, password: v.password, role: v.role, employeeId: v.employeeId ? Number(v.employeeId) : null });
        toast(t('addUser') + ' ✓'); refresh();
      } catch (err) { fail(err); }
    });
  }
  let restoreData = null;
  $('#backup-db').onclick = async () => {
    try {
      const token = await ensureApiToken();
      const res = await fetch('/api/settings/backup', { headers: token ? { 'X-Attendance-Token': token } : {} });
      if (!res.ok) throw new Error(t('failed'));
      const blob = await res.blob();
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `attendance-backup-${S.meta?.today ?? 'backup'}.sqlite`;
      document.body.append(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 0);
      toast(t('backupDatabase') + ' ✓');
    } catch (err) { fail(err); }
  };
  $('#restore-file').onchange = async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    $('#restore-name').textContent = file.name;
    const bytes = new Uint8Array(await file.arrayBuffer());
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    restoreData = btoa(bin);
    $('#restore-go').disabled = false;
  };
  $('#restore-go').onclick = () => modal(t('restoreDatabase'), `
    <p>${esc(t('restoreWarning'))}</p>
    <label class="field"><span>${esc(t('typeToConfirmRestore'))}</span><input id="restore-confirm" autocomplete="off" autocapitalize="characters" placeholder="RESTORE"></label>
    <div class="row" style="margin-top:12px"><button class="btn" type="button" data-close>${esc(t('cancel'))}</button><button class="btn danger" id="restore-confirm-go" disabled>${esc(t('restoreDatabase'))}</button></div>`, {
    onMount: (ov, close) => {
      const input = $('#restore-confirm', ov);
      const go = $('#restore-confirm-go', ov);
      input.addEventListener('input', () => { go.disabled = input.value.trim() !== 'RESTORE'; });
      go.onclick = async () => {
        go.disabled = true;
        try {
          await post('/settings/restore', { dataBase64: restoreData, confirmation: input.value.trim() });
          close();
          toast(t('databaseRestored') + ' ✓');
          location.reload();
        } catch (err) { fail(err); go.disabled = false; }
      };
      input.focus();
    },
  });
  $('#reset-db').onclick = () => modal(t('resetDatabase'), `
    <p>${esc(t('resetDatabaseWarning'))}</p>
    <label class="field"><span>${esc(t('typeToConfirmReset'))}</span><input id="reset-confirm" autocomplete="off" autocapitalize="characters" placeholder="DELETE"></label>
    <div class="row" style="margin-top:12px"><button class="btn" type="button" data-close>${esc(t('cancel'))}</button><button class="btn danger" id="reset-go" disabled>${esc(t('resetDatabaseGo'))}</button></div>`, {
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
  const pages = orderedNavItems().map((it) => ({ label: t(it.key), href: it.href }));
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
          people = r.rows.slice(0, 8).map((e) => ({ label: e.title ? `${e.title} · ${empName(e)}` : empName(e), href: `#/employees/${e.id}`, sub: e.employee_number }));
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
    const map = { departments: pageDepartments };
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
  main.innerHTML = `<div role="status"><span class="vh">${S.lang === 'ar' ? 'جارٍ التحميل…' : 'Loading…'}</span><div class="skl skl-title" aria-hidden="true"></div><div class="skl-card" aria-hidden="true"><div class="skl skl-line w40"></div><div class="skl skl-line"></div><div class="skl skl-line"></div><div class="skl skl-line w60"></div></div></div>`;
  try {
    S.meta = await get('/meta');
    const handler = resolve(parts);
    if (!handler) { main.innerHTML = empty(t('pageNotFound')); return; }
    await handler(main, query, parts);
    enhanceTables(main);
    syncDateLabels(main);
    pinShellBars(main);
  } catch (e) {
    main.innerHTML = `<div class="notice err" role="alert">${esc(e.message)}</div>`;
  }
  loadNotifCount();
}

/** Pins the shell stack: page title first, then filter/tool bars stacked beneath it,
 *  each offset by the measured heights above — so nothing overlaps while scrolling. */
function pinShellBars(main) {
  if (!main) return;
  const ph = main.querySelector('.page-head');
  let y = ph ? ph.offsetHeight : 0;
  main.style.setProperty('--ph', `${y}px`);
  main.querySelectorAll(':scope > .filters, :scope > .emp-tools, :scope > .tt-bar').forEach((b) => {
    b.style.top = `${y}px`;
    const mb = parseFloat(getComputedStyle(b).marginBottom) || 0;
    y += b.offsetHeight + mb;
  });
  const sel = main.querySelector(':scope > .tt-sel');
  if (sel) sel.style.top = `${y}px`;
}

function renderAuthGate(setup) {
  document.body.innerHTML = `
    <div class="auth-gate">
      <form class="card auth-card" id="auth-form">
        <div class="brand" style="justify-content:center"><img class="brand-ic" src="/icon.png" alt="" width="38" height="38"></div>
        <h1 style="text-align:center;margin:6px 0">${esc(t('appName'))}</h1>
        <p class="muted small" style="text-align:center">${esc(t(setup ? 'adminSetupHint' : 'signInHint'))}</p>
        ${field(t('username'), '<input name="username" required autocomplete="username">')}
        ${field(t('password'), `<input name="password" type="password" required minlength="8" autocomplete="${setup ? 'new-password' : 'current-password'}">`)}
        ${setup ? field(t('confirmPassword'), '<input name="confirm" type="password" required minlength="8" autocomplete="new-password">') : ''}
        <p class="notice err" id="auth-error" role="alert" hidden></p>
        <button class="btn primary" type="submit" style="width:100%">${esc(t(setup ? 'createAdminAccount' : 'signIn'))}</button>
      </form>
      <div class="toasts" id="toasts" aria-live="polite"></div>
    </div>`;
  const form = $('#auth-form');
  form.querySelector('input[name=username]')?.focus();
  form.onsubmit = async (e) => {
    e.preventDefault();
    const v = formValues(form);
    const errEl = $('#auth-error');
    const showErr = (msg) => { errEl.textContent = msg; errEl.hidden = false; };
    if (setup && v.password !== v.confirm) return showErr(t('passwordsDoNotMatch'));
    try {
      await post(setup ? '/auth/setup' : '/auth/login', { username: v.username, password: v.password });
      location.reload();
    } catch (err) {
      showErr(err.code === 'UNAUTHORIZED' ? t('loginFailed') : err.message);
    }
  };
}

async function boot() {
  mountIcons();
  let auth = null;
  try { auth = await get('/auth/status'); } catch { auth = null; }
  S.auth = auth;
  if (auth?.authenticated) { try { sessionStorage.removeItem('att.authRedirect'); } catch { /* storage unavailable */ } }
  if (auth && (auth.setupNeeded || auth.authRequired) && !auth.authenticated) { renderAuthGate(auth.setupNeeded); return; }
  S.settings = await get('/settings');
  S.lang = S.settings.language === 'ar' ? 'ar' : 'en';
  renderShell();
  window.addEventListener('hashchange', route);
  let rsT = null;
  window.addEventListener('resize', () => { clearTimeout(rsT); rsT = setTimeout(() => pinShellBars($('#main')), 150); });
  window.addEventListener('app:refresh', route);
  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); openPalette(); }
  });
  await route();
}
boot().catch((e) => { document.body.innerHTML = `<div class="notice err" style="margin:24px">${esc(e.message)}</div>`; });
