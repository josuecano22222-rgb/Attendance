import { catalogue, attInfo } from './statuses.js';
import { S, $, $$, t, esc, num, fmtDate, pick, empName, deptName, norm, get, post, put, del, refresh, toast, fail, modal, formValues, opts, field, empty, head, exportLink, chip, statusText, wkName, qs, ic, addDay, confirmAction, cappedNotice, crumbLink, sourceText, txText, activityText, fmtDateTime } from './core.js';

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
    designationId: q.designationId ?? '', branchId: q.branchId ?? '', maritalStatus: q.maritalStatus ?? '',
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
  const advKeys = ['designationId', 'branchId', 'maritalStatus', 'reportsToId', 'joiningFrom', 'joiningTo'];
  const advActive = advKeys.some((k) => f[k]);
  const anyActive = Boolean(f.q || f.status !== 'all' || f.departmentId || advActive);
  const empOpt = (r) => `${r.first_name} ${r.last_name}`.trim();
  const optName = (rows, id) => { const r = rows.find((x) => String(x.id) === String(id)); return r ? pick(r.name_en, r.name_ar) : ''; };
  const chipFor = (key, label, text) => `<span class="fchip">${esc(label)}: <strong>${esc(text)}</strong><button type="button" data-clear="${key}" aria-label="${esc(t('resetFilters'))}: ${esc(label)}">${ic('x', 'sm')}</button></span>`;
  const chips = [
    f.q ? chipFor('q', t('search'), f.q) : '',
    f.status !== 'all' ? chipFor('status', t('status'), statusText(f.status)) : '',
    f.departmentId ? chipFor('departmentId', t('department'), optName(S.meta.departments, f.departmentId)) : '',
    f.designationId ? chipFor('designationId', t('designation'), optName(S.meta.designations, f.designationId)) : '',
    f.branchId ? chipFor('branchId', t('branch'), optName(S.meta.branches, f.branchId)) : '',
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
      ${field(t('designation'), `<select id="fdes">${opts(S.meta.designations, 'id', (r) => pick(r.name_en, r.name_ar), f.designationId, t('allDesignations'))}</select>`)}
      ${field(t('branch'), `<select id="fbr">${opts(S.meta.branches, 'id', (r) => pick(r.name_en, r.name_ar), f.branchId, t('allBranches'))}</select>`)}
      ${field(t('maritalStatus'), `<select id="fmar">${opts([{ v: '', l: t('allMaritalStatuses') }, { v: 'Single', l: t('single') }, { v: 'Married', l: t('married') }], 'v', (r) => r.l, f.maritalStatus)}</select>`)}
      ${field(t('reportsTo'), `<select id="fmgr">${opts(S.meta.employees, 'id', empOpt, f.reportsToId, '—')}</select>`)}
      ${field(t('joiningFrom'), `<input type="date" id="fjf" value="${esc(f.joiningFrom)}">`)}
      ${field(t('joiningTo'), `<input type="date" id="fjt" value="${esc(f.joiningTo)}">`)}
    </div>
    ${chips.length ? `<div class="fchips">${chips.join('')}</div>` : ''}
  </div>`;
  const rows = data.rows.map((e) => `<tr data-id="${e.id}">
      <td class="num" data-label="${esc(t('employeeId'))}"><a href="#/employees/${e.id}">${esc(e.employee_number)}</a></td>
      <td class="emp-main" data-label="${esc(t('name'))}"><span class="emp-id">${avatarOf(e)}<span class="emp-id-text"><a class="emp-name" href="#/employees/${e.id}">${esc(empName(e))}</a>${e.email ? `<span class="emp-mail">${esc(e.email)}</span>` : ''}</span></span></td>
      <td data-label="${esc(t('department'))}">${esc(pick(e.department_en ?? '', e.department_ar))}</td>
      <td data-label="${esc(t('designation'))}">${esc(pick(e.designation_en ?? '', e.designation_ar))}</td>
      <td data-label="${esc(t('status'))}">${chip(e.status)}</td>
      <td data-label="${esc(t('maritalStatus'))}">${e.marital_status ? esc(t(e.marital_status === 'Married' ? 'married' : 'single')) : '<span class="muted">—</span>'}</td>
      <td class="num" data-label="${esc(t('joiningDate'))}">${fmtDate(e.joining_date)}</td>
      <td data-label="${esc(t('branch'))}">${esc(pick(e.branch_en ?? '', e.branch_ar))}</td>
      <td data-label="${esc(t('contactInfo'))}">${e.phone ? esc(e.phone) : (e.email ? esc(e.email) : '<span class="muted">—</span>')}${e.phone && e.email ? `<div class="muted small">${esc(e.email)}</div>` : ''}</td>
    </tr>`).join('');
  m.innerHTML = head(t('employees'), crumbLink(t('organization'), '#/employees'), `${exportLink('employees', f)}<button class="btn primary" id="new-emp">${ic('user-plus')} ${esc(t('newEmployee'))}</button>`, t('employeesSubtitle')) +
    `<div class="card metrics" role="group" aria-label="${esc(t('employees'))}">${metrics.map(([icon, label, v]) => `<div class="metric"><span class="m-ic">${ic(icon)}</span><div class="m-val">${num(v)}</div><div class="m-lab">${esc(label)}</div></div>`).join('')}</div>` +
    tools +
    `<div class="muted small" style="margin:0 2px 8px" aria-live="polite">${num(data.total)} ${esc(t('employees').toLowerCase())}${anyActive ? ` · ${esc(t('filteredFrom'))} ${num(all.total)}` : ''}</div>${data.total > data.rows.length ? cappedNotice(data.rows.length) : ''}` +
    (data.rows.length ? `<div class="table-wrap" data-api="/employees" data-tt-nosearch data-tt-noexport><table class="emp-table"><thead><tr><th data-lock>${esc(t('employeeId'))}</th><th data-lock>${esc(t('name'))}</th><th>${esc(t('department'))}</th><th>${esc(t('designation'))}</th><th>${esc(t('status'))}</th><th>${esc(t('maritalStatus'))}</th><th>${esc(t('joiningDate'))}</th><th>${esc(t('branch'))}</th><th>${esc(t('contactInfo'))}</th></tr></thead><tbody>${rows}</tbody></table></div>`
      : all.total ? empty(t('noMatchingEmployees'), t('filteredEmptyHint'), `<div class="cta"><button class="btn" id="freset2">${ic('refresh')} ${esc(t('resetFilters'))}</button></div>`)
      : empty(t('noEmployees'), t('noEmployeesHint'), `<div class="cta"><button class="btn primary" id="new-emp2">${ic('plus')} ${esc(t('newEmployee'))}</button>${!S.meta.hasData ? ` <button class="btn" id="demo2">${esc(t('loadDemo'))}</button>` : ''}</div>`));
  const go = (patch = {}) => {
    const nf = {
      q: $('#fq').value.trim(), status: $('#fs').value, departmentId: $('#fd').value,
      designationId: $('#fdes').value, branchId: $('#fbr').value, maritalStatus: $('#fmar').value,
      reportsToId: $('#fmgr').value, joiningFrom: $('#fjf').value, joiningTo: $('#fjt').value, ...patch,
    };
    location.hash = '#/employees?' + qs(nf);
  };
  let deb;
  $('#fq').addEventListener('input', () => { clearTimeout(deb); deb = setTimeout(go, 450); });
  $('#fq').addEventListener('change', go);
  ['fs', 'fd', 'fdes', 'fbr', 'fmar', 'fmgr', 'fjf', 'fjt'].forEach((id) => $('#' + id)?.addEventListener('change', go));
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
    ${field(t('headOfDepartment'), `<select name="headEmployeeId">${opts(S.meta.employees, 'id', (r) => `${r.first_name} ${r.last_name} (${r.employee_number})`, '', '—')}</select>`)}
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
  const who = (r) => `${r.first_name} ${r.last_name}`;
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
      ${field(t('branch'), `<select name="branchId">${opts(m.branches, 'id', (r) => pick(r.name_en, r.name_ar), e.branch_id, '—')}</select>`)}
      ${field(t('designation'), `<select name="designationId">${opts(m.designations, 'id', (r) => pick(r.name_en, r.name_ar), e.designation_id, '—')}</select>`)}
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
        for (const k of ['reportsToId', 'leaveApproverId', 'branchId', 'designationId', 'departmentId']) body[k] = body[k] ? Number(body[k]) : null;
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

// ---------- employee profile ----------
export async function pageEmployeeProfile(m, id, tab = 'overview') {
  const p = await get(`/employees/${id}/profile`);
  const e = p.employee;
  const dept = S.meta.departments.find((d) => d.id === e.department_id);
  const desig = S.meta.designations.find((d) => d.id === e.designation_id);
  const branch = S.meta.branches.find((d) => d.id === e.branch_id);
  const tabs = ['overview', 'attendance', 'leave', 'ledger', 'activity'];
  const labels = { overview: t('overview'), attendance: t('attendanceTab'), leave: t('leaveBalances'), ledger: t('ledger'), activity: t('activityTab') };
  const current = tabs.includes(tab) ? tab : 'overview';
  const person = (pid) => { const r = S.meta.employees.find((x) => x.id === pid); return r ? `${r.first_name} ${r.last_name}`.trim() : ''; };
  const kv = (k, v) => `<div><div class="muted small">${esc(k)}</div><div>${v || '—'}</div></div>`;
  const attSum = p.attendanceSummary ?? { present: 0, workingDays: 0, missingDays: 0, byCode: {}, from: '', to: '' };
  const otherCodes = catalogue().filter((x) => attSum.byCode[x.code] && x.code !== 'LV' && x.code !== 'HP').map((x) => `${x.code} ${attSum.byCode[x.code]}`).join(' · ');
  const attSummaryCard = `<div class="card" style="margin-bottom:12px"><h2>${esc(t('attendanceSummary'))}</h2><div class="form-grid">${[
    [t('presentDays'), attSum.present], [t('workingDays'), attSum.workingDays], [t('missingDays'), attSum.missingDays],
    [t('leaveDaysTaken'), (attSum.byCode.LV ?? 0) + (attSum.byCode.HP ?? 0)],
  ].map(([k, v]) => `<div><div class="muted small">${esc(k)}</div><div class="num" style="font-size:18px;font-weight:700">${num(v)}</div></div>`).join('')}</div>
  <div class="small muted" style="margin-top:8px">${esc(fmtDate(attSum.from))} → ${esc(fmtDate(attSum.to))}${otherCodes ? ` · ${esc(otherCodes)}` : ''}</div></div>`;
  const body = {
    overview: `<div class="grid cols-2">
      <section class="card"><h2>${esc(t('personalInfo'))}</h2><div class="form-grid">${[
        [t('employeeId'), esc(e.employee_number)],
        [t('fullName'), (e.full_name_ar || e.full_name) ? esc(e.full_name_ar || e.full_name) : ''],
        [t('maritalStatus'), e.marital_status ? esc(t(e.marital_status === 'Married' ? 'married' : 'single')) : ''],
        [t('email'), esc(e.email)],
        [t('phone'), esc(e.phone)],
      ].map(([k, v]) => kv(k, v)).join('')}</div></section>
      <section class="card"><h2>${esc(t('employmentInfo'))}</h2><div class="form-grid">${[
        [t('status'), chip(e.status)],
        [t('department'), esc(dept ? deptName(dept) : '')],
        [t('designation'), esc(desig ? pick(desig.name_en, desig.name_ar) : '')],
        [t('branch'), esc(branch ? pick(branch.name_en, branch.name_ar) : '')],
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
    activity: p.activity.length ? `<div class="table-wrap"><table><tbody>${p.activity.map((a) => `<tr><td class="num">${esc(fmtDateTime(a.at))}</td><td>${activityText(a.action, a.detail)}</td></tr>`).join('')}</tbody></table></div>` : empty(t('noActivity')),
  };
  const subLine = [desig ? pick(desig.name_en, desig.name_ar) : '', dept ? deptName(dept) : ''].filter(Boolean).join(' · ');
  m.innerHTML = `<div class="crumbs">${crumbLink(t('employees'), '#/employees')} · ${esc(e.employee_number)}</div>
    <div class="card prof-head">
      ${avatarOf(e, 'av-64')}
      <div class="prof-id">
        <h1 style="margin:0">${esc(empName(e))}${e.title ? ` <span class="muted prof-title">${esc(e.title)}</span>` : ''}</h1>
        <div class="muted small">${esc(subLine)}${subLine ? ' · ' : ''}${esc(t('joiningDate'))} ${fmtDate(e.joining_date)}</div>
        <div class="row prof-chips">${chip(e.status)}${e.marital_status ? `<span class="chip st-neutral">${esc(t(e.marital_status === 'Married' ? 'married' : 'single'))}</span>` : ''}${branch ? `<span class="chip st-neutral">${esc(pick(branch.name_en, branch.name_ar))}</span>` : ''}</div>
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
}

export function ledgerTable(rows) {
  if (!rows.length) return empty(t('noData'));
  return `<div class="table-wrap" data-tt-actions><table><thead><tr><th>${esc(t('posted'))}</th><th>${esc(t('employee'))}</th><th>${esc(t('leaveTypeLbl'))}</th><th>${esc(t('txType'))}</th><th>${esc(t('from'))}</th><th>${esc(t('to'))}</th><th>${esc(t('days'))}</th><th>${esc(t('runningBalance'))}</th></tr></thead><tbody>
  ${rows.map((r) => `<tr><td class="num">${fmtDate(String(r.created_at).slice(0, 10))}</td><td>${esc(r.employee_name ?? '')}</td><td>${esc(pick(r.type_en, r.type_ar))}</td><td>${esc(txText(r.transaction_type))}</td><td class="num">${fmtDate(r.from_date)}</td><td class="num">${fmtDate(r.to_date)}</td><td class="num" style="color:${r.leaves < 0 ? 'var(--absent)' : 'var(--present)'}">${r.leaves > 0 ? '+' : ''}${num(r.leaves)}</td><td class="num"><strong>${num(r.running_balance)}</strong></td></tr>`).join('')}
  </tbody></table></div>`;
}

// ---------- organisation ----------
export async function pageDepartments(m) {
  const deps = S.meta.departments;
  m.innerHTML = head(t('departments'), crumbLink(t('organization'), '#/employees')) +
    `<div class="grid cols-2"><section class="card"><h2>${esc(t('departments'))}</h2>${deps.length ? `<div class="table-wrap" style="border:none" data-api="/departments"><table><thead><tr><th>${esc(t('nameEn'))}</th><th>${esc(t('nameAr'))}</th><th>${esc(t('parentDepartment'))}</th><th>${esc(t('headOfDepartment'))}</th><th></th></tr></thead><tbody>${deps.map((d) => `<tr data-id="${d.id}"><td>${d.is_group ? '<strong>' : ''}${esc(d.name_en)}${d.is_group ? '</strong>' : ''}</td><td dir="rtl">${esc(d.name_ar)}</td><td>${esc(d.parent_en ?? '')}</td><td>${esc(d.head_name ?? '')}</td><td class="actions"><button class="btn sm" data-de="${d.id}">${esc(t('edit'))}</button> <button class="btn sm danger" data-dd="${d.id}">${esc(t('delete'))}</button></td></tr>`).join('')}</tbody></table></div>` : empty(t('noData'))}</section>
    <form class="card form-grid" id="df" style="align-content:start">
      ${field(t('nameEn'), `<input name="nameEn" required>`, true)}
      ${field(t('nameAr'), `<input name="nameAr" dir="rtl">`)}
      ${field(t('parentDepartment'), `<select name="parentId">${opts(deps.filter((d) => d.is_group), 'id', deptName, '', '—')}</select>`)}
      ${field(t('headOfDepartment'), `<select name="headEmployeeId">${opts(S.meta.employees, 'id', (r) => `${r.first_name} ${r.last_name}`, '', '—')}</select>`)}
      <label class="check"><input type="checkbox" name="isGroup"> ${esc(t('isGroup'))}</label>
      <div style="grid-column:1/-1"><button class="btn primary" type="submit">${esc(t('create'))}</button></div></form></div>`;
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
      ${field(t('headOfDepartment'), `<select name="headEmployeeId">${opts(S.meta.employees, 'id', (r) => `${r.first_name} ${r.last_name}`, d.head_employee_id ?? '', '—')}</select>`)}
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

export function pageSimpleMaster(kind) {
  return async (m) => {
    const rows = kind === 'branches' ? S.meta.branches : S.meta.designations;
    const label = t(kind);
    m.innerHTML = head(label, crumbLink(t('organization'), '#/employees')) +
      `<div class="grid cols-2"><section class="card"><h2>${esc(label)}</h2>${rows.length ? `<div class="table-wrap" style="border:none"><table><thead><tr><th>${esc(t('nameEn'))}</th><th>${esc(t('nameAr'))}</th><th></th></tr></thead><tbody>${rows.map((r) => `<tr data-id="${r.id}"><td>${esc(r.name_en)}</td><td dir="rtl">${esc(r.name_ar)}</td><td class="actions"><button class="btn sm" data-me="${r.id}">${esc(t('edit'))}</button> <button class="btn sm danger" data-md="${r.id}">${esc(t('delete'))}</button></td></tr>`).join('')}</tbody></table></div>` : empty(t('noData'))}</section>
      <form class="card form-grid" id="mf2" style="align-content:start">${field(t('nameEn'), `<input name="nameEn" required>`, true)}${field(t('nameAr'), `<input name="nameAr" dir="rtl">`)}<div style="grid-column:1/-1"><button class="btn primary" type="submit">${esc(t('add'))}</button></div></form></div>`;
    $('#mf2').onsubmit = async (e) => {
      e.preventDefault();
      try { await post(kind === 'branches' ? '/branches' : '/designations', formValues(e.target)); S.meta = await get('/meta'); toast(t('save') + ' ✓'); refresh(); } catch (err) { fail(err); }
    };
    $$('[data-me]', m).forEach((b) => { b.onclick = () => {
      const r = rows.find((x) => x.id === Number(b.dataset.me));
      if (!r) return;
      const html = `<form id="mfe" class="form-grid">
        ${field(t('nameEn'), `<input name="nameEn" required value="${esc(r.name_en)}">`, true)}
        ${field(t('nameAr'), `<input name="nameAr" dir="rtl" value="${esc(r.name_ar)}">`)}
        <div style="grid-column:1/-1" class="row"><button class="btn" type="button" data-close>${esc(t('cancel'))}</button><button class="btn primary" type="submit">${esc(t('save'))}</button></div></form>`;
      modal(`${t('edit')}: ${r.name_en}`, html, { onMount: (ov, close) => {
        $('#mfe', ov).onsubmit = async (e) => {
          e.preventDefault();
          try { await put(`/${kind}/${r.id}`, formValues(e.target)); S.meta = await get('/meta'); toast(t('save') + ' ✓'); close(); refresh(); } catch (err) { fail(err); }
        };
      }});
    }; });
    $$('[data-md]', m).forEach((b) => { b.onclick = async () => { const r = rows.find((x) => String(x.id) === b.dataset.md); if (!(await confirmAction(`${t('delete')} ${r ? r.name_en : ''}? ${t('cannotUndo')}`))) return; try { await del(`/${kind}/${b.dataset.md}`); S.meta = await get('/meta'); toast(t('deleted') + ' ✓'); refresh(); } catch (e) { fail(e); } }; });
  };
}
