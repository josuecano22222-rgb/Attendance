import { catalogue, attInfo } from './statuses.js';
import { S, $, $$, t, esc, num, fmtDate, pick, empName, empLabel, deptName, norm, get, post, put, del, refresh, toast, fail, modal, formValues, opts, field, empty, head, exportLink, chip, statusText, wkName, qs, ic, addDay, confirmAction, cappedNotice, crumbLink, sourceText, txText, activityText, fmtDateTime } from './core.js';

// ---------- dashboard ----------
export async function pageDashboard(m) {
  const d = await get('/dashboard');
  const c = d.cards;
  const day = (s) => `#/attendance?from=${d.today}&to=${d.today}&status=${encodeURIComponent(s)}`;
  const cards = [
    ['presentToday', c.presentToday, `#/attendance?from=${d.today}&to=${d.today}&codes=P,L,TA,TC`, 'st-present'],
    ['absentToday', c.absentToday, day('A'), 'st-absent'],
    ['halfDayToday', c.halfDayToday, `#/attendance?from=${d.today}&to=${d.today}&codes=HA,HP`, 'st-half'],
    ['onLeaveToday', c.onLeaveToday, `#/attendance?from=${d.today}&to=${d.today}&codes=LV`, 'st-leave'],
    ['onLeaveThisMonth', c.onLeaveThisMonth, '#/leave', 'st-leave'],
    ['unmarkedToday', c.unmarkedToday, `#/attendance-tool?date=${d.today}`, ''],
    ['pendingLeaveRequests', c.pendingLeaveRequests, '#/leave', 'st-warn'],
    ['lateToday', c.lateToday, `#/attendance?from=${d.today}&to=${d.today}&late=1`, ''],
  ];
  // Trend segments follow the status catalogue order and colours.
  const order = catalogue().map((x) => x.code);
  const colors = Object.fromEntries(catalogue().map((x) => [x.code, x.color]));
  const totalOf = (r) => order.reduce((s, k) => s + (r[k] ?? 0), 0);
  const maxT = Math.max(1, ...d.trend.map(totalOf));
  const bars = d.trend.map((r) => {
    const segs = order.map((s) => {
      const v = r[s] ?? 0;
      return v ? `<div class="seg" title="${esc(statusText(s))}: ${v}" style="height:${(v / maxT) * 100}%;background:${colors[s]}"></div>` : '';
    }).join('');
    return `<a class="bar-col" href="#/attendance?from=${r.date}&to=${r.date}" aria-label="${esc(fmtDate(r.date))}"><div class="bar">${segs}</div><div class="bar-label">${esc(r.date.slice(8))}</div></a>`;
  }).join('');
  const maxType = Math.max(1, ...d.byType.map((x) => x.n));
  const setup = !S.meta.hasData ? `<div class="card" style="margin-bottom:14px"><h2>${esc(t('setupGuide'))}</h2>
    <div class="checklist">${['setupStep1', 'setupStep2', 'setupStep4', 'setupStep5', 'setupStep6'].map((k) => `<label><input type="checkbox" disabled> ${esc(t(k))}</label>`).join('')}</div>
    <div class="row" style="margin-top:12px"><button class="btn primary" id="demo">${esc(t('loadDemo'))}</button><a class="btn" href="#/settings">${esc(t('settings'))}</a></div></div>` : '';
  m.innerHTML = head(t('dashboard'), `${S.settings.company_name ?? ''} · ${fmtDate(d.today)}`) + setup +
    `<div class="grid cards" style="margin-bottom:14px">${cards.map(([k, v, href, cls]) => `<a class="card clickable kpi" href="${href}" style="color:inherit"><div class="label">${esc(t(k))}</div><div class="value ${cls}">${num(v)}</div></a>`).join('')}</div>
    <div class="grid cols-2">
      <div class="card"><h2>${esc(t('trend14'))}</h2><div class="bars">${d.trend.every((r) => totalOf(r) === 0) ? `<div class="muted" style="padding:8px 0">${esc(t('noData'))}</div>` : bars}</div>
        <div class="legend">${order.map((s) => { const info = attInfo(s); return `<span title="${esc(info?.hint ?? '')}"><i style="background:${colors[s]}"></i><b>${esc(s)}</b> ${esc(S.lang === 'ar' ? (info?.ar ?? s) : (info?.en ?? s))}</span>`; }).join('')}</div></div>
      <div class="card"><h2>${esc(t('leaveByType'))}</h2>${d.byType.length ? d.byType.map((r) => `<div style="margin-bottom:10px"><div class="row" style="justify-content:space-between"><span>${esc(pick(r.name_en, r.name_ar))}</span><span class="num">${num(r.n)}</span></div><div class="hbar"><div style="width:${(r.n / maxType) * 100}%;background:${esc(r.color)}"></div></div></div>`).join('') : `<div class="muted">${esc(t('noData'))}</div>`}</div>
    </div>`;
  $('#demo')?.addEventListener('click', async () => { try { await post('/demo'); toast(t('hasDemo')); S.meta = await get('/meta'); refresh(); } catch (e) { fail(e); } });
}

// ---------- employees ----------
const AV_PALETTE = ['#2563eb', '#0d9488', '#7c3aed', '#b45309', '#be185d', '#0369a1', '#15803d', '#9333ea'];
/** Initials avatar with a deterministic muted background (the app stores no photos). */
export const avatarOf = (e, cls = '') => {
  const name = empName(e).trim();
  const initials = name.split(/\s+/).slice(0, 2).map((w) => w[0]).join('').toUpperCase() || '?';
  let h = 0;
  for (const ch of String(e.employee_number ?? e.id ?? name)) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return `<span class="avatar ${cls}" style="background:${AV_PALETTE[h % AV_PALETTE.length]}" aria-hidden="true">${esc(initials)}</span>`;
};

export async function pageEmployees(m, q) {
  const f = {
    q: q.q ?? '', status: q.status ?? 'all', departmentId: q.departmentId ?? '',
    maritalStatus: q.maritalStatus ?? '',
    reportsToId: q.reportsToId ?? '', joiningFrom: q.joiningFrom ?? '', joiningTo: q.joiningTo ?? '',
  };
  const [data, all, dash] = await Promise.all([
    get('/employees?' + qs(f)),
    get('/employees?limit=5000'),
    get('/dashboard').catch(() => null),
  ]);
  const since30 = addDay(S.meta.today, -29);
  const metrics = [
    ['users', t('totalEmployees'), all.total],
    ['check', t('activeEmployees'), all.rows.filter((e) => ['Active', 'On Notice'].includes(e.status)).length],
    ['ban', t('inactiveEmployees'), all.rows.filter((e) => e.status === 'Inactive').length],
    ['clock-check', t('onLeaveToday'), dash?.cards?.onLeaveToday ?? 0],
    ['user-plus', t('recentlyAdded'), all.rows.filter((e) => e.created_at && e.created_at.slice(0, 10) >= since30).length],
  ];
  const advKeys = ['maritalStatus', 'reportsToId', 'joiningFrom', 'joiningTo'];
  const advActive = advKeys.some((k) => f[k]);
  const anyActive = Boolean(f.q || f.status !== 'all' || f.departmentId || advActive);
  const empOpt = (r) => empLabel(r);
  const optName = (rows, id) => { const r = rows.find((x) => String(x.id) === String(id)); return r ? pick(r.name_en, r.name_ar) : ''; };
  const chipFor = (key, label, text) => `<span class="fchip">${esc(label)}: <strong>${esc(text)}</strong><button type="button" data-clear="${key}" aria-label="${esc(t('resetFilters'))}: ${esc(label)}">${ic('x', 'sm')}</button></span>`;
  const chips = [
    f.q ? chipFor('q', t('search'), f.q) : '',
    f.status !== 'all' ? chipFor('status', t('status'), statusText(f.status)) : '',
    f.departmentId ? chipFor('departmentId', t('department'), optName(S.meta.departments, f.departmentId)) : '',
    f.maritalStatus ? chipFor('maritalStatus', t('maritalStatus'), t(f.maritalStatus === 'Married' ? 'married' : 'single')) : '',
    f.reportsToId ? chipFor('reportsToId', t('reportsTo'), empOpt(S.meta.employees.find((x) => String(x.id) === f.reportsToId) ?? {})) : '',
    f.joiningFrom ? chipFor('joiningFrom', t('joiningFrom'), fmtDate(f.joiningFrom)) : '',
    f.joiningTo ? chipFor('joiningTo', t('joiningTo'), fmtDate(f.joiningTo)) : '',
  ].filter(Boolean);
  const tools = `<div class="card emp-tools">
    <div class="filters" style="margin:0">
      ${field(t('search'), `<input type="search" id="fq" value="${esc(f.q)}" placeholder="${esc(t('searchPeople'))}" aria-label="${esc(t('searchPeople'))}">`)}
      ${field(t('status'), `<select id="fs">${opts([{ v: 'all', l: t('allStatuses') }, ...['Active', 'Inactive', 'Suspended', 'On Notice', 'Left'].map((s) => ({ v: s, l: statusText(s) }))], 'v', (r) => r.l, f.status)}</select>`)}
      ${field(t('department'), `<select id="fd">${opts(S.meta.departments, 'id', deptName, f.departmentId, t('allDepartments'))}</select>`)}
      <button type="button" class="btn ghost" id="adv-toggle" aria-expanded="${advActive}" aria-controls="adv-row">${ic('sliders')} ${esc(t('advancedFilters'))}</button>
      ${anyActive ? `<button type="button" class="btn ghost" id="freset">${ic('refresh')} ${esc(t('resetFilters'))}</button>` : ''}
    </div>
    <div class="filters" id="adv-row" style="margin:12px 0 0" ${advActive ? '' : 'hidden'}>
      ${field(t('maritalStatus'), `<select id="fmar">${opts([{ v: '', l: t('allMaritalStatuses') }, { v: 'Single', l: t('single') }, { v: 'Married', l: t('married') }], 'v', (r) => r.l, f.maritalStatus)}</select>`)}
      ${field(t('reportsTo'), `<select id="fmgr">${opts(S.meta.employees, 'id', empOpt, f.reportsToId, '—')}</select>`)}
      ${field(t('joiningFrom'), `<input type="date" id="fjf" value="${esc(f.joiningFrom)}">`)}
      ${field(t('joiningTo'), `<input type="date" id="fjt" value="${esc(f.joiningTo)}">`)}
    </div>
    ${chips.length ? `<div class="fchips">${chips.join('')}</div>` : ''}
  </div>`;
  const rows = data.rows.map((e) => `<tr data-id="${e.id}">
      <td class="num" data-label="${esc(t('employeeId'))}"><a href="#/employees/${e.id}">${esc(e.employee_number)}</a></td>
      <td data-label="${esc(t('title'))}">${e.title ? esc(e.title) : '<span class="muted">—</span>'}</td>
      <td class="emp-main" data-label="${esc(t('name'))}"><span class="emp-id">${avatarOf(e)}<span class="emp-id-text"><a class="emp-name" href="#/employees/${e.id}">${esc(empName(e))}</a>${e.email ? `<span class="emp-mail">${esc(e.email)}</span>` : ''}</span></span></td>
      <td data-label="${esc(t('department'))}">${esc(pick(e.department_en ?? '', e.department_ar))}</td>
      <td data-label="${esc(t('status'))}">${chip(e.status)}</td>
      <td data-label="${esc(t('maritalStatus'))}">${e.marital_status ? esc(t(e.marital_status === 'Married' ? 'married' : 'single')) : '<span class="muted">—</span>'}</td>
      <td class="num" data-label="${esc(t('joiningDate'))}">${fmtDate(e.joining_date)}</td>
      <td data-label="${esc(t('contactInfo'))}">${e.phone ? esc(e.phone) : (e.email ? esc(e.email) : '<span class="muted">—</span>')}${e.phone && e.email ? `<div class="muted small">${esc(e.email)}</div>` : ''}</td>
    </tr>`).join('');
  m.innerHTML = head(t('employees'), crumbLink(t('organization'), '#/employees'), `<button class="btn" id="imp-emp">${ic('upload')} ${esc(t('importData'))}</button>${exportLink('employees', f)}<button class="btn primary" id="new-emp">${ic('user-plus')} ${esc(t('newEmployee'))}</button>`, t('employeesSubtitle')) +
    `<div class="card metrics" role="group" aria-label="${esc(t('employees'))}">${metrics.map(([icon, label, v]) => `<div class="metric"><span class="m-ic">${ic(icon)}</span><div class="m-val">${num(v)}</div><div class="m-lab">${esc(label)}</div></div>`).join('')}</div>` +
    tools +
    `<div class="muted small" style="margin:0 2px 8px" aria-live="polite">${num(data.total)} ${esc(t('employees').toLowerCase())}${anyActive ? ` · ${esc(t('filteredFrom'))} ${num(all.total)}` : ''}</div>${data.total > data.rows.length ? cappedNotice(data.rows.length) : ''}` +
    (data.rows.length ? `<div class="table-wrap" data-api="/employees" data-tt-nosearch data-tt-noexport><table class="emp-table"><thead><tr><th data-lock>${esc(t('employeeId'))}</th><th>${esc(t('title'))}</th><th data-lock>${esc(t('name'))}</th><th>${esc(t('department'))}</th><th>${esc(t('status'))}</th><th>${esc(t('maritalStatus'))}</th><th>${esc(t('joiningDate'))}</th><th>${esc(t('contactInfo'))}</th></tr></thead><tbody>${rows}</tbody></table></div>`
      : all.total ? empty(t('noMatchingEmployees'), t('filteredEmptyHint'), `<div class="cta"><button class="btn" id="freset2">${ic('refresh')} ${esc(t('resetFilters'))}</button></div>`)
      : empty(t('noEmployees'), t('noEmployeesHint'), `<div class="cta"><button class="btn primary" id="new-emp2">${ic('plus')} ${esc(t('newEmployee'))}</button>${!S.meta.hasData ? ` <button class="btn" id="demo2">${esc(t('loadDemo'))}</button>` : ''}</div>`));
  const go = (patch = {}) => {
    const nf = {
      q: $('#fq').value.trim(), status: $('#fs').value, departmentId: $('#fd').value,
      maritalStatus: $('#fmar').value,
      reportsToId: $('#fmgr').value, joiningFrom: $('#fjf').value, joiningTo: $('#fjt').value, ...patch,
    };
    location.hash = '#/employees?' + qs(nf);
  };
  let deb;
  $('#fq').addEventListener('input', () => { clearTimeout(deb); deb = setTimeout(go, 450); });
  $('#fq').addEventListener('change', go);
  ['fs', 'fd', 'fmar', 'fmgr', 'fjf', 'fjt'].forEach((id) => $('#' + id)?.addEventListener('change', go));
  $('#adv-toggle').onclick = () => {
    const row = $('#adv-row');
    const open = row.hidden;
    row.hidden = !open;
    $('#adv-toggle').setAttribute('aria-expanded', String(open));
  };
  $('#freset')?.addEventListener('click', () => { location.hash = '#/employees'; });
  $('#freset2')?.addEventListener('click', () => { location.hash = '#/employees'; });
  $$('[data-clear]', m).forEach((b) => b.addEventListener('click', () => go({ [b.dataset.clear]: b.dataset.clear === 'status' ? 'all' : '' })));
  $('#new-emp').onclick = () => employeeForm();
  $('#imp-emp').onclick = () => importDialog('employees');
  $('#new-emp2')?.addEventListener('click', () => employeeForm());
  $('#demo2')?.addEventListener('click', async () => { try { await post('/demo'); S.meta = await get('/meta'); refresh(); } catch (e) { fail(e); } });
}

/** Department combobox: type to filter, Enter/click to pick, or create a new one inline. */
function deptCombo(currentId) {
  const d = currentId ? S.meta.departments.find((x) => x.id === currentId) : null;
  return `<div class="combo" data-combo>
    <label class="field"><span>${esc(t('department'))}</span>
    <input type="text" class="combo-input" autocomplete="off" role="combobox" aria-expanded="false" aria-autocomplete="list" aria-controls="dept-list" placeholder="${esc(t('deptSearchHint'))}" value="${esc(d ? deptName(d) : '')}"><span class="combo-chev" aria-hidden="true">${ic('chevron-down')}</span></label>
    <span class="small muted">${esc(t('deptSearchHint'))}</span>
    <input type="hidden" name="departmentId" value="${esc(currentId ?? '')}">
    <div class="combo-list" id="dept-list" role="listbox" hidden></div></div>`;
}
export function mountCombo(root) {
  const combo = root.querySelector('[data-combo]');
  if (!combo) return;
  const input = combo.querySelector('.combo-input');
  const hidden = combo.querySelector('[name=departmentId]');
  const list = combo.querySelector('.combo-list');
  const choose = (dep) => { hidden.value = dep.id; input.value = deptName(dep); list.hidden = true; input.setAttribute('aria-expanded', 'false'); };
  const render = () => {
    const raw = input.value.trim();
    const q = norm(raw);
    const matches = S.meta.departments.filter((d) => !q || norm(d.name_en).includes(q) || norm(d.name_ar).includes(q));
    const exact = S.meta.departments.some((d) => norm(d.name_en) === q || norm(d.name_ar) === q);
    let html = matches.map((d) => `<button type="button" role="option" data-id="${d.id}">${esc(deptName(d))}${d.is_group ? ' ·' : ''}</button>`).join('');
    if (q && !exact) html += `<button type="button" class="create" data-create>+ ${esc(S.lang === 'ar' ? 'إنشاء' : 'Create')} “${esc(raw)}”</button>`;
    list.innerHTML = html || `<div class="muted small" style="padding:8px 12px">${esc(t('nothingFound'))}</div>`;
    list.hidden = false;
    input.setAttribute('aria-expanded', 'true');
  };
  input.addEventListener('focus', render);
  input.addEventListener('input', () => { hidden.value = ''; render(); });
  input.addEventListener('blur', () => setTimeout(() => { list.hidden = true; input.setAttribute('aria-expanded', 'false'); }, 150));
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      const first = list.querySelector('button[data-id]');
      if (first) { e.preventDefault(); choose(S.meta.departments.find((d) => String(d.id) === first.dataset.id)); }
    }
  });
  list.addEventListener('mousedown', (e) => e.preventDefault());
  list.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.hasAttribute('data-create')) return createDepartmentInline(input.value.trim(), choose);
    choose(S.meta.departments.find((d) => String(d.id) === b.dataset.id));
  });
}
function createDepartmentInline(name, done) {
  const parents = S.meta.departments.filter((d) => d.is_group);
  const html = `<form id="mini-dept" class="form-grid">
    ${field(t('nameEn'), `<input name="nameEn" required value="${esc(name)}">`, true)}
    ${field(t('nameAr'), `<input name="nameAr" dir="rtl">`)}
    ${field(t('parentDepartment'), `<select name="parentId">${opts(parents, 'id', deptName, '', '—')}</select>`)}
    ${field(t('headOfDepartment'), `<select name="headEmployeeId">${opts(S.meta.employees, 'id', (r) => empLabel(r), '', '—')}</select>`)}
    <label class="check"><input type="checkbox" name="isGroup"> ${esc(t('isGroup'))}</label>
    <div style="grid-column:1/-1" class="row"><button class="btn" type="button" data-close>${esc(t('cancel'))}</button><button class="btn primary" type="submit">${esc(t('create'))}</button></div></form>`;
  modal(`${t('create')}: ${t('departments')}`, html, {
    onMount: (ov, close) => {
      $('#mini-dept', ov).onsubmit = async (e) => {
        e.preventDefault();
        try {
          const v = formValues(e.target);
          const dep = await post('/departments', { ...v, parentId: v.parentId ? Number(v.parentId) : null, headEmployeeId: v.headEmployeeId ? Number(v.headEmployeeId) : null });
          S.meta = await get('/meta');
          toast(t('create') + ' ✓');
          close();
          done(S.meta.departments.find((d) => d.id === dep.id) ?? dep);
        } catch (err) { fail(err); }
      };
    },
  });
}

export function employeeForm(emp = null) {
  const e = emp ?? {};
  const m = S.meta;
  const others = m.employees.filter((x) => x.id !== e.id);
  const who = (r) => empLabel(r);
  const html = `<form id="emp-form">
    <fieldset class="fset"><legend>${esc(t('personalInfo'))}</legend><div class="form-grid">
      ${field(t('title'), `<input name="title" value="${esc(e.title ?? '')}">`)}
      ${field(t('firstName'), `<input name="firstName" required value="${esc(e.first_name ?? '')}">`, true)}
      ${field(t('middleName'), `<input name="middleName" value="${esc(e.middle_name ?? '')}">`)}
      ${field(t('lastName'), `<input name="lastName" value="${esc(e.last_name ?? '')}">`)}
      ${field(t('familyName'), `<input name="familyName" value="${esc(e.family_name ?? '')}">`)}
      ${field(t('fullNameAr'), `<input name="fullNameAr" dir="rtl" lang="ar" value="${esc(e.full_name_ar ?? '')}"><span class="small muted">${esc(t('fullNameArHint'))}</span>`)}
      ${field(t('maritalStatus'), `<select name="maritalStatus">${opts([{ v: '', l: '—' }, { v: 'Single', l: t('single') }, { v: 'Married', l: t('married') }], 'v', (r) => r.l, e.marital_status ?? '')}</select>`)}
      ${field(t('email'), `<input type="email" name="email" value="${esc(e.email ?? '')}">`)}
      ${field(t('phone'), `<input name="phone" value="${esc(e.phone ?? '')}">`)}
    </div></fieldset>
    <fieldset class="fset"><legend>${esc(t('employmentInfo'))}</legend><div class="form-grid">
      ${field(t('employeeId'), `<input name="employeeNumber" value="${esc(e.employee_number ?? '')}" placeholder="${esc(t('autoNumber'))}"${emp ? ' readonly' : ''}>`)}
      ${field(t('status'), `<select name="status">${opts(['Active', 'Inactive', 'Suspended', 'On Notice', 'Left'].map((s) => ({ v: s, l: statusText(s) })), 'v', (r) => r.l, e.status ?? 'Active')}</select>`)}
      ${deptCombo(e.department_id)}
      ${field(t('reportsTo'), `<select name="reportsToId">${opts(others, 'id', who, e.reports_to_id, '—')}</select>`)}
      ${field(t('leaveApprover'), `<select name="leaveApproverId">${opts(others, 'id', who, e.leave_approver_id, '—')}</select>`)}
      ${field(t('joiningDate'), `<input type="date" name="joiningDate" required value="${esc(e.joining_date ?? m.today)}">`, true)}
      ${field(t('relievingDate'), `<input type="date" name="relievingDate" value="${esc(e.relieving_date ?? '')}">`)}
      ${field(t('deviceId'), `<input name="deviceId" value="${esc(e.device_id ?? '')}">`)}
    </div></fieldset>
    <div class="row" style="justify-content:flex-end;margin-top:4px"><button class="btn" type="button" data-close>${esc(t('cancel'))}</button><button class="btn primary" type="submit">${ic('check')} ${esc(t('save'))}</button></div>
  </form>`;
  let dirty = false;
  modal(emp ? `${t('edit')}: ${empName(e)}` : t('newEmployee'), html, {
    wide: true,
    confirmDiscard: async () => !dirty || confirmAction(t('unsavedChanges')),
    onMount: (ov, close) => {
      mountCombo(ov);
      const form = $('#emp-form', ov);
      const snap = () => JSON.stringify([...new FormData(form).entries()].sort());
      const initial = snap();
      const markDirty = () => { dirty = snap() !== initial; };
      form.addEventListener('input', markDirty);
      form.addEventListener('change', markDirty);
      form.onsubmit = async (ev) => {
        ev.preventDefault();
        const body = formValues(ev.target);
        for (const k of ['reportsToId', 'leaveApproverId', 'departmentId']) body[k] = body[k] ? Number(body[k]) : null;
        if (!body.employeeNumber) delete body.employeeNumber;
        if (!String(body.fullNameAr ?? '').trim()) delete body.fullNameAr;
        try {
          if (emp) await put(`/employees/${e.id}`, body); else await post('/employees', body);
          S.meta = await get('/meta');
          toast(t('save') + ' ✓');
          dirty = false;
          close();
          refresh();
        } catch (err) { fail(err); }
      };
    },
  });
}

// ---------- advanced import (file -> mapping -> preview -> commit) ----------
const IMPORT_FIELDS = {
  employees: [
    ['employeeNumber', 'employeeId', 0], ['title', 'title', 0], ['firstName', 'firstName', 1],
    ['middleName', 'middleName', 0], ['lastName', 'lastName', 0], ['familyName', 'familyName', 0],
    ['fullNameAr', 'fullNameAr', 0], ['maritalStatus', 'maritalStatus', 0], ['status', 'status', 0],
    ['department', 'department', 0], ['reportsTo', 'reportsTo', 0], ['leaveApprover', 'leaveApprover', 0],
    ['joiningDate', 'joiningDate', 1], ['relievingDate', 'relievingDate', 0], ['email', 'email', 0],
    ['phone', 'phone', 0], ['deviceId', 'deviceId', 0],
  ],
  departments: [
    ['nameEn', 'nameEn', 1], ['nameAr', 'nameAr', 0], ['parent', 'parentDepartment', 0], ['head', 'headOfDepartment', 0],
  ],
};

export function importDialog(dataset) {
  const fields = IMPORT_FIELDS[dataset];
  let parsed = null;
  const optsHtml = dataset === 'employees'
    ? `<label class="check"><input type="checkbox" id="imp-opt-dept" checked> ${esc(t('createMissingDepartments'))}</label>
       <label class="check"><input type="checkbox" id="imp-opt-update"> ${esc(t('updateExistingEmployees'))}</label>`
    : '';
  const html = `<p class="muted small" style="margin-top:0">${esc(t('importFileHint'))}</p>
    <div class="row" style="justify-content:flex-start">
      <label class="btn" for="imp-file">${ic('upload')} ${esc(t('chooseFile'))}</label>
      <a class="btn ghost" href="/api/import/${dataset}/template" download>${ic('download')} ${esc(t('downloadTemplate'))}</a>
      <span class="muted small" id="imp-fname"></span>
    </div>
    <input type="file" id="imp-file" accept=".csv,.xlsx" hidden>
    <div id="imp-map" hidden>
      <h3 style="margin:16px 0 8px">${esc(t('columnMapping'))}</h3>
      <div class="form-grid">${fields.map(([key, labelKey, required]) => field(t(labelKey), `<select name="map_${key}"></select>`, !!required)).join('')}</div>
      ${optsHtml}
      <div class="row" style="justify-content:flex-end;margin-top:12px"><button type="button" class="btn primary" id="imp-preview">${esc(t('previewImport'))}</button></div>
    </div>
    <div id="imp-result" hidden></div>
    <div id="imp-done" hidden></div>`;
  modal(dataset === 'employees' ? t('importEmployees') : t('importDepartments'), html, {
    wide: true,
    onMount: (ov, close) => {
      const collect = () => {
        const mapping = {};
        for (const [key] of fields) {
          const sel = $(`select[name="map_${key}"]`, ov);
          mapping[key] = sel && sel.value !== '' ? Number(sel.value) : null;
        }
        return {
          headers: parsed.headers, rows: parsed.rows, mapping,
          options: {
            createDepartments: !!$('#imp-opt-dept', ov)?.checked,
            updateExisting: !!$('#imp-opt-update', ov)?.checked,
          },
        };
      };
      const renderMap = () => {
        const headerRows = parsed.headers.map((h, i) => ({ i, h: h || `#${i + 1}` }));
        for (const [key] of fields) {
          const sel = $(`select[name="map_${key}"]`, ov);
          const suggested = parsed.suggestedMapping?.[key];
          sel.innerHTML = opts(headerRows, 'i', (r) => r.h, suggested == null ? '' : String(suggested), t('ignoreColumn'));
        }
        $('#imp-map', ov).hidden = false;
        $('#imp-result', ov).hidden = true;
        $('#imp-done', ov).hidden = true;
      };
      const stChip = {
        ready: ['st-ok', 'impReady'], update: ['st-warn', 'impUpdate'],
        duplicate: ['st-neutral', 'impDuplicate'], error: ['st-err', 'impError'],
      };
      const renderPreview = (prev) => {
        const s = prev.summary;
        const canImport = s.ready + s.update > 0;
        const cap = 200;
        const shown = prev.rows.slice(0, cap);
        const box = $('#imp-result', ov);
        box.innerHTML = `<h3 style="margin:16px 0 8px">${esc(t('previewImport'))}</h3>
          <div class="row">
            <span class="chip st-ok">${esc(t('rowsReady'))}: <strong>${num(s.ready)}</strong></span>
            ${s.update ? `<span class="chip st-warn">${esc(t('rowsToUpdate'))}: <strong>${num(s.update)}</strong></span>` : ''}
            ${s.duplicate ? `<span class="chip st-neutral">${esc(t('rowsDuplicate'))}: <strong>${num(s.duplicate)}</strong></span>` : ''}
            ${s.error ? `<span class="chip st-err">${esc(t('rowsWithErrors'))}: <strong>${num(s.error)}</strong></span>` : ''}
            ${s.departmentsToCreate?.length ? `<span class="chip st-warn">${esc(t('departmentsCreated'))}: ${s.departmentsToCreate.map(esc).join(', ')}</span>` : ''}
          </div>
          <div class="table-wrap" style="max-height:340px;margin-top:10px"><table><thead><tr><th>#</th><th>${esc(t('name'))}</th><th>${esc(t('status'))}</th><th></th></tr></thead><tbody>
          ${shown.map((r) => { const [cls, lk] = stChip[r.status]; const detail = [...(r.errors ?? []), ...(r.warnings ?? [])].join('; '); return `<tr><td class="num">${r.row}</td><td>${esc([r.employeeNumber, r.label].filter(Boolean).join(' · ') || r.label)}</td><td><span class="chip ${cls}">${esc(t(lk))}</span></td><td class="small">${esc(detail)}</td></tr>`; }).join('')}
          </tbody></table></div>
          ${prev.rows.length > cap ? `<p class="muted small">${esc(t('showingRowsOf').replace('{n}', String(cap)).replace('{total}', num(prev.rows.length)))}</p>` : ''}
          <div class="row" style="justify-content:flex-end;margin-top:12px"><button type="button" class="btn primary" id="imp-commit" ${canImport ? '' : 'disabled'}>${esc(t('doImport'))} (${num(s.ready + s.update)})</button></div>`;
        box.hidden = false;
        $('#imp-commit', ov)?.addEventListener('click', async () => {
          try {
            const res = await post(`/import/${dataset}/commit`, collect());
            const problems = [...(res.failed ?? []), ...(res.linkFailed ?? [])];
            $('#imp-done', ov).innerHTML = `<h3 style="margin:16px 0 8px">${esc(t('importDone'))}</h3>
              <div class="row">
                <span class="chip st-ok">${esc(t('importCreated'))}: <strong>${num(res.created?.length ?? 0)}</strong></span>
                ${res.updated?.length ? `<span class="chip st-warn">${esc(t('importUpdated'))}: <strong>${num(res.updated.length)}</strong></span>` : ''}
                ${res.skipped?.length ? `<span class="chip st-neutral">${esc(t('importSkipped'))}: <strong>${num(res.skipped.length)}</strong></span>` : ''}
                ${problems.length ? `<span class="chip st-err">${esc(t('importFailed'))}: <strong>${num(problems.length)}</strong></span>` : ''}
                ${res.departmentsCreated?.length ? `<span class="chip st-ok">${esc(t('departmentsCreated'))}: ${res.departmentsCreated.map(esc).join(', ')}</span>` : ''}
                ${res.linked ? `<span class="chip st-ok">${esc(t('managersLinked'))}: <strong>${num(res.linked)}</strong></span>` : ''}
              </div>
              ${problems.length ? `<ul class="small">${problems.slice(0, 50).map((f) => `<li>${esc(f.label ?? ('#' + f.row))} — ${esc(f.error)}</li>`).join('')}</ul>` : ''}
              <div class="row" style="justify-content:flex-end;margin-top:12px"><button type="button" class="btn" data-close-link>${esc(t('close'))}</button></div>`;
            $('#imp-done', ov).hidden = false;
            $('[data-close-link]', ov).onclick = () => close(true);
            S.meta = await get('/meta');
            refresh();
            toast(t('importDone') + ' ✓');
          } catch (err) { fail(err); }
        });
      };
      $('#imp-file', ov).addEventListener('change', async (e) => {
        const file = e.target.files[0];
        if (!file) return;
        $('#imp-fname', ov).textContent = file.name;
        try {
          const bytes = new Uint8Array(await file.arrayBuffer());
          let bin = '';
          for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
          parsed = await post('/import/parse', { dataBase64: btoa(bin), fileName: file.name, dataset });
          renderMap();
        } catch (err) { fail(err); }
      });
      $('#imp-preview', ov).addEventListener('click', async () => {
        try {
          const prev = await post(`/import/${dataset}/preview`, collect());
          renderPreview(prev);
        } catch (err) { fail(err); }
      });
    },
  });
}

// ---------- employee profile ----------
export async function pageEmployeeProfile(m, id, tab = 'overview') {
  const p = await get(`/employees/${id}/profile`);
  const e = p.employee;
  const plus84 = new Date(new Date(S.meta.today + 'T00:00:00Z').getTime() + 84 * 864e5).toISOString().slice(0, 10);
  const doData = tab === 'dayOffs' ? await get(`/employees/${id}/day-offs`).catch(() => ({ rules: [], suggestions: [] })) : null;
  const doPreview = tab === 'dayOffs' ? await get(`/employees/${id}/day-offs/preview?from=${S.meta.today}&to=${plus84}`).catch(() => ({ dates: [], conflicts: [] })) : null;

  const dept = S.meta.departments.find((d) => d.id === e.department_id);
  const tabs = ['overview', 'attendance', 'leave', 'dayOffs', 'ledger', 'activity'];
  const labels = { overview: t('overview'), attendance: t('attendanceTab'), leave: t('leaveBalances'), dayOffs: t('dayOffsTab'), ledger: t('ledger'), activity: t('activityTab') };
  const current = tabs.includes(tab) ? tab : 'overview';
  const person = (pid) => { const r = S.meta.employees.find((x) => x.id === pid); return r ? empLabel(r) : ''; };
  const kv = (k, v) => `<div><div class="muted small">${esc(k)}</div><div>${v || '—'}</div></div>`;
  const attSum = p.attendanceSummary ?? { present: 0, workingDays: 0, missingDays: 0, byCode: {}, from: '', to: '' };
  const otherCodes = catalogue().filter((x) => attSum.byCode[x.code] && x.code !== 'LV' && x.code !== 'HP').map((x) => `${x.code} ${attSum.byCode[x.code]}`).join(' · ');
  const attSummaryCard = `<div class="card" style="margin-bottom:12px"><h2>${esc(t('attendanceSummary'))}</h2><div class="form-grid">${[
    [t('presentDays'), attSum.present], [t('workingDays'), attSum.workingDays], [t('missingDays'), attSum.missingDays],
    [t('leaveDaysTaken'), (attSum.byCode.LV ?? 0) + (attSum.byCode.HP ?? 0)],
  ].map(([k, v]) => `<div><div class="muted small">${esc(k)}</div><div class="num" style="font-size:18px;font-weight:700">${num(v)}</div></div>`).join('')}</div>
  <div class="small muted" style="margin-top:8px">${esc(fmtDate(attSum.from))} → ${esc(fmtDate(attSum.to))}${otherCodes ? ` · ${esc(otherCodes)}` : ''}</div></div>`;

  const nthKey = (n) => (n === -1 ? 'nthLast' : `nth${n}`);
  const patternText = (r) => {
    const day = wkName(r.weekday);
    if (r.kind === 'weekly') return `${t('everyWeekday')} ${day}`;
    if (r.kind === 'interval') return `${t('everyNWeeks').replace('{n}', String(r.interval_weeks ?? r.intervalWeeks ?? 2))} ${day} · ${t('seriesStartsOn')} ${fmtDate(r.anchor_date ?? r.anchorDate)}`;
    return `${t(nthKey(r.nth))} ${day} ${t('nthOfMonth')}`;
  };
  const validityText = (r) => [
    r.valid_from ? `${t('effectiveFrom')} ${fmtDate(r.valid_from)}` : '',
    r.valid_until ? `${t('effectiveUntil').replace(' (optional)', '')} ${fmtDate(r.valid_until)}` : '',
  ].filter(Boolean).join(' · ');
  const draftMatches = (dr, dStr) => {
    if (dr.validFrom && dStr < dr.validFrom) return false;
    if (dr.validUntil && dStr > dr.validUntil) return false;
    const wd = new Date(dStr + 'T00:00:00Z').getUTCDay();
    if (dr.kind === 'weekly') return dr.weekdays.has(wd);
    if (dr.kind === 'interval') {
      if (wd !== dr.weekday || !dr.anchorDate || dStr < dr.anchorDate) return false;
      const weeks = Math.round((Date.parse(dStr) - Date.parse(dr.anchorDate)) / 6048e5);
      return weeks >= 0 && weeks % dr.intervalWeeks === 0;
    }
    if (wd !== dr.weekday) return false;
    if (dr.nth === -1) return new Date(Date.parse(dStr) + 7 * 864e5).getUTCMonth() !== new Date(Date.parse(dStr)).getUTCMonth();
    return Math.ceil(Number(dStr.slice(8, 10)) / 7) === dr.nth;
  };
  const nextOccurrence = (r) => {
    const dr = {
      kind: r.kind, weekday: r.weekday, weekdays: new Set([r.weekday]),
      intervalWeeks: r.interval_weeks, anchorDate: r.anchor_date, nth: r.nth,
      validFrom: r.valid_from, validUntil: r.valid_until,
    };
    for (let i = 0; i < 370; i++) {
      const d = new Date(new Date(S.meta.today + 'T00:00:00Z').getTime() + i * 864e5).toISOString().slice(0, 10);
      if (draftMatches(dr, d)) return fmtDate(d);
    }
    return '—';
  };
  function buildDayOffsHtml() {
    const rules = doData?.rules ?? [];
    const sugs = doData?.suggestions ?? [];
    const wdOpts = (sel) => opts([0, 1, 2, 3, 4, 5, 6].map((v) => ({ v, l: wkName(v) })), 'v', (r) => r.l, String(sel));
    const sugHtml = sugs.length ? `<div class="notice" style="margin-bottom:12px"><strong>${esc(t('smartSuggestion'))}</strong>${sugs.map((s, i) => `<div class="row" style="justify-content:space-between;margin-top:6px"><span>${esc(s.kind === 'interval' ? t('suggestionBiweekly') : t('suggestionWeekly'))}`.replace('{n}', String(s.unmarked)).replace('{total}', String(s.occurrences)).replace('{day}', wkName(s.weekday)) + ` <span class="chip st-warn">${num(s.confidence)}% ${esc(t('confidenceLabel'))}</span></span><button type="button" class="btn sm primary" data-do-suggest="${i}">${esc(t('applySuggestion'))}</button></div>`).join('')}</div>` : '';
    const rulesHtml = rules.length ? rules.map((r, i) => `<div class="do-rule"><div><strong>${esc(patternText(r))}</strong>${r.note ? ` <span class="muted small">· ${esc(r.note)}</span>` : ''}<div class="muted small">${esc(validityText(r))}${validityText(r) ? ' · ' : ''}${esc(t('dayOffsTab'))}: ${esc(nextOccurrence(r))}</div></div><div class="row"><button type="button" class="btn sm" data-do-edit="${i}">${esc(t('edit'))}</button> <button type="button" class="btn sm danger" data-do-del="${i}">${esc(t('delete'))}</button></div></div>`).join('') : `<p class="muted">${esc(t('noDayOffRules'))}</p>`;
    const previewHtml = doPreview ? `<h3 style="margin:18px 0 6px">${esc(t('nextDayOffs'))}</h3>${doPreview.dates.length ? `<div class="row">${doPreview.dates.slice(0, 14).map((d) => `<span class="chip st-ok">${esc(fmtDate(d))}</span>`).join('')}</div>` : `<p class="muted small">${esc(t('noData'))}</p>`}${doPreview.conflicts.length ? `<p class="small" style="margin-top:8px">${esc(t('dayOffConflicts'))} ${doPreview.conflicts.map((d) => esc(fmtDate(d))).join(', ')}</p>` : ''}` : '';
    return `<section class="card"><h2>${esc(t('dayOffsTab'))}</h2>
      ${sugHtml}
      ${rulesHtml}
      <h3 id="do-form-title" style="margin:18px 0 4px">${esc(t('addDayOffRule'))}</h3>
      <div class="segrow" id="do-kind">
        <button type="button" class="btn sm segbtn" data-kind="weekly" aria-pressed="true">${esc(t('dayOffKindWeekly'))}</button>
        <button type="button" class="btn sm segbtn" data-kind="interval" aria-pressed="false">${esc(t('dayOffKindInterval'))}</button>
        <button type="button" class="btn sm segbtn" data-kind="nth" aria-pressed="false">${esc(t('dayOffKindNth'))}</button>
      </div>
      <div id="do-weekly"><div class="muted small">${esc(t('chooseWeekdays'))}</div><div class="wdchips" id="do-weekdays">${[0, 1, 2, 3, 4, 5, 6].map((d) => `<button type="button" class="btn sm wdchip" data-wd="${d}" aria-pressed="false">${esc(wkName(d))}</button>`).join('')}</div></div>
      <div id="do-interval" hidden><div class="form-grid">
        ${field(t('weekdayLabel'), `<select id="do-int-weekday">${wdOpts(5)}</select>`)}
        ${field(t('intervalWeeksLabel'), `<input type="number" id="do-int-n" min="2" max="12" value="2">`)}
        ${field(t('seriesStartsOn'), `<input type="date" id="do-int-anchor">`)}
      </div></div>
      <div id="do-nth" hidden><div class="form-grid">
        ${field(t('patternLabel'), `<select id="do-nth-sel">${opts([{ v: '1', l: t('nth1') }, { v: '2', l: t('nth2') }, { v: '3', l: t('nth3') }, { v: '4', l: t('nth4') }, { v: '-1', l: t('nthLast') }], 'v', (r) => r.l, '-1')}</select>`)}
        ${field(t('weekdayLabel'), `<select id="do-nth-weekday">${wdOpts(5)}</select>`)}
      </div></div>
      <div class="form-grid" style="margin-top:8px">
        ${field(t('effectiveFrom'), `<input type="date" id="do-from" value="${esc(S.meta.today)}">`)}
        ${field(t('effectiveUntil'), `<input type="date" id="do-until">`)}
        ${field(t('note'), `<input id="do-note">`)}
      </div>
      <div id="do-cal" class="do-cal"></div>
      <p class="small muted" id="do-summary"></p>
      <div class="row" style="justify-content:flex-end"><button type="button" class="btn" id="do-cancel-edit" hidden>${esc(t('cancel'))}</button><button type="button" class="btn primary" id="do-save">${ic('check')} ${esc(t('save'))}</button></div>
      ${previewHtml}
    </section>`;
  }
  const dayOffsHtml = tab === 'dayOffs' ? buildDayOffsHtml() : '';

  const body = {
    overview: `<div class="grid cols-2">
      <section class="card"><h2>${esc(t('personalInfo'))}</h2><div class="form-grid">${[
        [t('employeeId'), esc(e.employee_number)],
        [t('title'), esc(e.title ?? '')],
        [t('fullName'), (e.full_name_ar || e.full_name) ? esc(e.full_name_ar || e.full_name) : ''],
        [t('maritalStatus'), e.marital_status ? esc(t(e.marital_status === 'Married' ? 'married' : 'single')) : ''],
        [t('email'), esc(e.email)],
        [t('phone'), esc(e.phone)],
      ].map(([k, v]) => kv(k, v)).join('')}</div></section>
      <section class="card"><h2>${esc(t('employmentInfo'))}</h2><div class="form-grid">${[
        [t('status'), chip(e.status)],
        [t('department'), esc(dept ? deptName(dept) : '')],
        [t('reportsTo'), esc(person(e.reports_to_id))],
        [t('leaveApprover'), esc(person(e.leave_approver_id))],
        [t('joiningDate'), fmtDate(e.joining_date)],
        [t('relievingDate'), fmtDate(e.relieving_date)],
        [t('deviceId'), esc(e.device_id)],
      ].map(([k, v]) => kv(k, v)).join('')}</div></section>
    </div>` + attSummaryCard,
    attendance: attSummaryCard + (p.attendance.length ? `<div class="table-wrap"><table><thead><tr><th>${esc(t('date'))}</th><th>${esc(t('status'))}</th><th>${esc(t('source'))}</th><th>${esc(t('notes'))}</th></tr></thead><tbody>${p.attendance.map((a) => `<tr><td class="num">${fmtDate(a.att_date)}</td><td>${chip(a.status)}${a.remaining_half_status ? ' → ' + chip(a.remaining_half_status) : ''}</td><td>${esc(sourceText(a.source))}</td><td>${esc(a.notes)}</td></tr>`).join('')}</tbody></table></div>` : empty(t('noData'))),
    leave: `<div class="table-wrap"><table><thead><tr><th>${esc(t('leaveTypeLbl'))}</th><th>${esc(t('total'))}</th><th>${esc(t('used'))}</th><th>${esc(t('expired'))}</th><th>${esc(t('pending'))}</th><th>${esc(t('balance'))}</th><th>${esc(t('available'))}</th></tr></thead><tbody>${p.leaveSummary.map((r) => `<tr><td><span class="swatch" style="background:${esc(r.color)}"></span>${esc(pick(r.nameEn, r.nameAr))}</td><td class="num">${num(r.total)}</td><td class="num">${num(r.used)}</td><td class="num">${num(r.expired)}</td><td class="num">${num(r.pending)}</td><td class="num">${num(r.balance)}</td><td class="num">${num(r.available)}</td></tr>`).join('')}</tbody></table></div>`,
    ledger: ledgerTable(p.ledger),
    dayOffs: dayOffsHtml,
    activity: p.activity.length ? `<div class="table-wrap"><table><tbody>${p.activity.map((a) => `<tr><td class="num">${esc(fmtDateTime(a.at))}</td><td>${activityText(a.action, a.detail)}</td></tr>`).join('')}</tbody></table></div>` : empty(t('noActivity')),
  };

  const initDayOffs = () => {
    const rules = doData?.rules ?? [];
    const sugs = doData?.suggestions ?? [];
    let kind = 'weekly';
    let editingId = null;
    const weekdays = new Set();
    const companyWeekend = (() => { try { return JSON.parse(S.settings.weekly_off || '[0,6]'); } catch { return [0, 6]; } })();
    const el = (s) => $(s, m);
    const draft = () => ({
      kind, weekdays,
      weekday: Number((kind === 'interval' ? el('#do-int-weekday') : el('#do-nth-weekday'))?.value || 5),
      intervalWeeks: Number(el('#do-int-n')?.value || 2),
      anchorDate: el('#do-int-anchor')?.value || null,
      nth: Number(el('#do-nth-sel')?.value || -1),
      validFrom: el('#do-from').value || null,
      validUntil: el('#do-until').value || null,
      note: el('#do-note').value.trim(),
    });
    const nextOnWeekday = (wd) => {
      const t0 = new Date(S.meta.today + 'T00:00:00Z').getTime();
      const add = (wd - new Date(t0).getUTCDay() + 7) % 7;
      return new Date(t0 + add * 864e5).toISOString().slice(0, 10);
    };
    const renderCal = () => {
      const dr = draft();
      const t0 = new Date(S.meta.today + 'T00:00:00Z').getTime();
      const first = t0 - new Date(t0).getUTCDay() * 864e5;
      let cells = [0, 1, 2, 3, 4, 5, 6].map((i) => `<div class="cal-h">${esc(wkName(i))}</div>`).join('');
      let count84 = 0;
      for (let i = 0; i < 56; i++) {
        const d = new Date(first + i * 864e5);
        const ds = d.toISOString().slice(0, 10);
        const wd = d.getUTCDay();
        const off = draftMatches(dr, ds);
        if (off && ds >= S.meta.today && i < 84) count84++;
        cells += `<div class="cal-c${companyWeekend.includes(wd) ? ' cal-wknd' : ''}${off ? ' cal-off' : ''}${ds === S.meta.today ? ' cal-today' : ''}${ds < S.meta.today ? ' cal-past' : ''}" title="${esc(fmtDate(ds))}">${d.getUTCDate()}</div>`;
      }
      for (let i = 56; i < 84; i++) {
        const d = new Date(first + i * 864e5);
        if (draftMatches(dr, d.toISOString().slice(0, 10))) count84++;
      }
      el('#do-cal').innerHTML = cells;
      const pat = dr.kind === 'weekly'
        ? `${t('everyWeekday')} ${[...dr.weekdays].sort().map(wkName).join(', ') || '—'}`
        : patternText({ ...dr, interval_weeks: dr.intervalWeeks, anchor_date: dr.anchorDate });
      el('#do-summary').textContent = `${pat} · ${count84} ${t('dayOffCountIn12w')}`;
    };
    const setKind = (k) => {
      kind = k;
      $$('#do-kind .segbtn', m).forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.kind === k)));
      el('#do-weekly').hidden = k !== 'weekly';
      el('#do-interval').hidden = k !== 'interval';
      el('#do-nth').hidden = k !== 'nth';
      if (k === 'interval') el('#do-int-anchor').value = nextOnWeekday(Number(el('#do-int-weekday').value));
      renderCal();
    };
    $$('#do-kind .segbtn', m).forEach((b) => { b.onclick = () => setKind(b.dataset.kind); });
    $$('#do-weekdays .wdchip', m).forEach((b) => {
      b.onclick = () => {
        const wd = Number(b.dataset.wd);
        if (weekdays.has(wd)) { weekdays.delete(wd); b.setAttribute('aria-pressed', 'false'); }
        else { weekdays.add(wd); b.setAttribute('aria-pressed', 'true'); }
        renderCal();
      };
    });
    ['#do-int-weekday', '#do-int-n', '#do-int-anchor', '#do-nth-sel', '#do-nth-weekday', '#do-from', '#do-until'].forEach((s) => {
      el(s)?.addEventListener('change', () => {
        if (s === '#do-int-weekday') el('#do-int-anchor').value = nextOnWeekday(Number(el(s).value));
        renderCal();
      });
    });
    const singlePayload = (dr, base) => (dr.kind === 'interval'
      ? { kind: 'interval', weekday: dr.weekday, intervalWeeks: dr.intervalWeeks, anchorDate: dr.anchorDate, ...base }
      : { kind: 'nth', weekday: dr.weekday, nth: dr.nth, ...base });
    el('#do-save').onclick = async () => {
      const dr = draft();
      const base = { validFrom: dr.validFrom, validUntil: dr.validUntil, note: dr.note };
      try {
        if (editingId) {
          await put(`/employees/${id}/day-offs/${editingId}`, singlePayload(dr, base));
        } else if (dr.kind === 'weekly') {
          if (!dr.weekdays.size) return toast(t('chooseWeekdays'), 'err');
          for (const wd of [...dr.weekdays].sort()) await post(`/employees/${id}/day-offs`, { kind: 'weekly', weekday: wd, ...base });
        } else {
          await post(`/employees/${id}/day-offs`, singlePayload(dr, base));
        }
        toast(t('save') + ' ✓');
        refresh();
      } catch (err) { fail(err); }
    };
    const resetEdit = () => {
      editingId = null;
      el('#do-form-title').textContent = t('addDayOffRule');
      el('#do-cancel-edit').hidden = true;
    };
    el('#do-cancel-edit').onclick = () => { resetEdit(); };
    $$('[data-do-edit]', m).forEach((b) => {
      b.onclick = () => {
        const r = rules[Number(b.dataset.doEdit)];
        if (!r) return;
        editingId = r.id;
        setKind(r.kind);
        weekdays.clear();
        if (r.kind === 'weekly') weekdays.add(r.weekday);
        $$('#do-weekdays .wdchip', m).forEach((c) => c.setAttribute('aria-pressed', String(weekdays.has(Number(c.dataset.wd)))));
        if (r.kind === 'interval') { el('#do-int-weekday').value = String(r.weekday); el('#do-int-n').value = r.interval_weeks; el('#do-int-anchor').value = r.anchor_date ?? ''; }
        if (r.kind === 'nth') { el('#do-nth-weekday').value = String(r.weekday); el('#do-nth-sel').value = String(r.nth); }
        el('#do-from').value = r.valid_from ?? S.meta.today;
        el('#do-until').value = r.valid_until ?? '';
        el('#do-note').value = r.note ?? '';
        el('#do-form-title').textContent = t('editDayOffRule');
        el('#do-cancel-edit').hidden = false;
        renderCal();
      };
    });
    $$('[data-do-del]', m).forEach((b) => {
      b.onclick = async () => {
        const r = rules[Number(b.dataset.doDel)];
        if (!r) return;
        if (!(await confirmAction(`${t('delete')}: ${patternText(r)}? ${t('cannotUndo')}`))) return;
        try { await del(`/employees/${id}/day-offs/${r.id}`); toast(t('delete') + ' ✓'); refresh(); } catch (err) { fail(err); }
      };
    });
    $$('[data-do-suggest]', m).forEach((b) => {
      b.onclick = async () => {
        const s = sugs[Number(b.dataset.doSuggest)];
        if (!s) return;
        try {
          await post(`/employees/${id}/day-offs`, { kind: s.kind, weekday: s.weekday, intervalWeeks: s.intervalWeeks || 1, anchorDate: s.anchorDate, validFrom: S.meta.today });
          toast(t('save') + ' ✓');
          refresh();
        } catch (err) { fail(err); }
      };
    });
    renderCal();
  };

  const subLine = dept ? deptName(dept) : '';
  m.innerHTML = `<div class="crumbs">${crumbLink(t('employees'), '#/employees')} · ${esc(e.employee_number)}</div>
    <div class="card prof-head">
      ${avatarOf(e, 'av-64')}
      <div class="prof-id">
        <h1 style="margin:0">${esc(empLabel(e))}</h1>
        <div class="muted small">${esc(subLine)}${subLine ? ' · ' : ''}${esc(t('joiningDate'))} ${fmtDate(e.joining_date)}</div>
        <div class="row prof-chips">${chip(e.status)}${e.marital_status ? `<span class="chip st-neutral">${esc(t(e.marital_status === 'Married' ? 'married' : 'single'))}</span>` : ''}</div>
      </div>
      <span class="grow"></span>
      <div class="row">
        <button class="btn" id="edit-emp">${ic('pencil')} ${esc(t('edit'))}</button>
        <button class="btn primary" id="apply-leave">${ic('file-plus')} ${esc(t('newApplication'))}</button>
        <button class="btn icon-btn danger" id="del-emp" aria-label="${esc(t('delete'))}" data-tip="${esc(t('delete'))}">${ic('trash')}</button>
      </div>
    </div>` +
    `<div class="tabs" role="tablist">${tabs.map((k) => `<button role="tab" aria-selected="${k === current}" data-tab="${k}">${esc(labels[k])}</button>`).join('')}</div>
    <div role="tabpanel">${body[current]}</div>`;
  $$('[data-tab]', m).forEach((b) => { b.onclick = () => { location.hash = `#/employees/${id}/${b.dataset.tab}`; }; });
  $('#edit-emp').onclick = () => employeeForm(e);
  $('#apply-leave').onclick = () => { location.hash = `#/leave/new?employeeId=${e.id}`; };
  $('#del-emp').onclick = async () => {
    if (!(await confirmAction(`${t('delete')} ${empName(e)} (${esc(e.employee_number)})? ${t('cannotUndo')}`))) return;
    try { await del(`/employees/${e.id}`); toast(t('delete') + ' ✓'); location.hash = '#/employees'; }
    catch (err) { modal(t('deleteBlocked'), `<div class="notice warn">${esc(err.message)}</div><p class="small muted">${esc(t('suggestInactive'))}</p>`, { footer: `<button class="btn" data-close>${esc(t('close'))}</button>` }); }
  };
  if (tab === 'dayOffs') initDayOffs();
}

export function ledgerTable(rows) {
  if (!rows.length) return empty(t('noData'));
  return `<div class="table-wrap" data-tt-actions><table><thead><tr><th>${esc(t('posted'))}</th><th>${esc(t('title'))}</th><th>${esc(t('employee'))}</th><th>${esc(t('leaveTypeLbl'))}</th><th>${esc(t('txType'))}</th><th>${esc(t('from'))}</th><th>${esc(t('to'))}</th><th>${esc(t('days'))}</th><th>${esc(t('runningBalance'))}</th></tr></thead><tbody>
  ${rows.map((r) => `<tr><td class="num">${fmtDate(String(r.created_at).slice(0, 10))}</td><td>${r.title ? esc(r.title) : '<span class="muted">—</span>'}</td><td>${esc(empName(r))}</td><td>${esc(pick(r.type_en, r.type_ar))}</td><td>${esc(txText(r.transaction_type))}</td><td class="num">${fmtDate(r.from_date)}</td><td class="num">${fmtDate(r.to_date)}</td><td class="num" style="color:${r.leaves < 0 ? 'var(--absent)' : 'var(--present)'}">${r.leaves > 0 ? '+' : ''}${num(r.leaves)}</td><td class="num"><strong>${num(r.running_balance)}</strong></td></tr>`).join('')}
  </tbody></table></div>`;
}

// ---------- organisation ----------
export async function pageDepartments(m) {
  const deps = S.meta.departments;
  const _imp = () => importDialog('departments');
  m.innerHTML = head(t('departments'), crumbLink(t('organization'), '#/employees'), `<button class="btn" id="imp-dept">${ic('upload')} ${esc(t('importData'))}</button>`) +
    `<div class="grid cols-2"><section class="card"><h2>${esc(t('departments'))}</h2>${deps.length ? `<div class="table-wrap" style="border:none" data-api="/departments"><table><thead><tr><th>${esc(t('nameEn'))}</th><th>${esc(t('nameAr'))}</th><th>${esc(t('parentDepartment'))}</th><th>${esc(t('headOfDepartment'))}</th><th></th></tr></thead><tbody>${deps.map((d) => `<tr data-id="${d.id}"><td>${d.is_group ? '<strong>' : ''}${esc(d.name_en)}${d.is_group ? '</strong>' : ''}</td><td dir="rtl">${esc(d.name_ar)}</td><td>${esc(d.parent_en ?? '')}</td><td>${esc(d.head_name ?? '')}</td><td class="actions"><button class="btn sm" data-de="${d.id}">${esc(t('edit'))}</button> <button class="btn sm danger" data-dd="${d.id}">${esc(t('delete'))}</button></td></tr>`).join('')}</tbody></table></div>` : empty(t('noData'))}</section>
    <form class="card form-grid" id="df" style="align-content:start">
      ${field(t('nameEn'), `<input name="nameEn" required>`, true)}
      ${field(t('nameAr'), `<input name="nameAr" dir="rtl">`)}
      ${field(t('parentDepartment'), `<select name="parentId">${opts(deps.filter((d) => d.is_group), 'id', deptName, '', '—')}</select>`)}
      ${field(t('headOfDepartment'), `<select name="headEmployeeId">${opts(S.meta.employees, 'id', (r) => empLabel(r), '', '—')}</select>`)}
      <label class="check"><input type="checkbox" name="isGroup"> ${esc(t('isGroup'))}</label>
      <div style="grid-column:1/-1"><button class="btn primary" type="submit">${esc(t('create'))}</button></div></form></div>`;
  $('#imp-dept').onclick = _imp;
  $('#df').onsubmit = async (e) => {
    e.preventDefault();
    const v = formValues(e.target);
    try {
      await post('/departments', { ...v, parentId: v.parentId ? Number(v.parentId) : null, headEmployeeId: v.headEmployeeId ? Number(v.headEmployeeId) : null });
      S.meta = await get('/meta'); toast(t('create') + ' ✓'); refresh();
    } catch (err) { fail(err); }
  };
  $$('[data-de]', m).forEach((b) => { b.onclick = () => {
    const d = deps.find((x) => x.id === Number(b.dataset.de));
    if (!d) return;
    const html = `<form id="efd" class="form-grid">
      ${field(t('nameEn'), `<input name="nameEn" required value="${esc(d.name_en)}">`, true)}
      ${field(t('nameAr'), `<input name="nameAr" dir="rtl" value="${esc(d.name_ar)}">`)}
      ${field(t('parentDepartment'), `<select name="parentId">${opts(deps.filter((x) => x.is_group && x.id !== d.id), 'id', deptName, d.parent_id ?? '', '—')}</select>`)}
      ${field(t('headOfDepartment'), `<select name="headEmployeeId">${opts(S.meta.employees, 'id', (r) => empLabel(r), d.head_employee_id ?? '', '—')}</select>`)}
      <label class="check"><input type="checkbox" name="isGroup" ${d.is_group ? 'checked' : ''}> ${esc(t('isGroup'))}</label>
      <div style="grid-column:1/-1" class="row"><button class="btn" type="button" data-close>${esc(t('cancel'))}</button><button class="btn primary" type="submit">${esc(t('save'))}</button></div></form>`;
    modal(`${t('edit')}: ${d.name_en}`, html, { onMount: (ov, close) => {
      $('#efd', ov).onsubmit = async (e) => {
        e.preventDefault();
        const v = formValues(e.target);
        try {
          await put(`/departments/${d.id}`, { ...v, parentId: v.parentId ? Number(v.parentId) : null, headEmployeeId: v.headEmployeeId ? Number(v.headEmployeeId) : null });
          S.meta = await get('/meta'); toast(t('save') + ' ✓'); close(); refresh();
        } catch (err) { fail(err); }
      };
    }});
  }; });
  $$('[data-dd]', m).forEach((b) => { b.onclick = async () => { const d = deps.find((x) => String(x.id) === b.dataset.dd); if (!(await confirmAction(`${t('delete')} ${d ? d.name_en : ''}? ${t('cannotUndo')}`))) return; try { await del(`/departments/${b.dataset.dd}`); S.meta = await get('/meta'); refresh(); } catch (e) { fail(e); } }; });
}

