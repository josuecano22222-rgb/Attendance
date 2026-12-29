import { catalogue, attInfo } from './statuses.js';
import { S, $, $$, t, esc, num, fmtDate, pick, empName, deptName, norm, get, post, put, del, refresh, toast, fail, modal, formValues, opts, field, empty, head, exportLink, chip, statusText, wkName, qs } from './core.js';

// ---------- dashboard ----------
export async function pageDashboard(m) {
  const d = await get('/dashboard');
  const c = d.cards;
  const day = (s) => `#/attendance?from=${d.today}&to=${d.today}&status=${encodeURIComponent(s)}`;
  const cards = [
    ['presentToday', c.presentToday, `#/attendance?from=${d.today}&to=${d.today}`, 'st-present'],
    ['absentToday', c.absentToday, day('A'), 'st-absent'],
    ['halfDayToday', c.halfDayToday, `#/attendance?from=${d.today}&to=${d.today}`, 'st-half'],
    ['onLeaveToday', c.onLeaveToday, '#/leave', 'st-leave'],
    ['onLeaveThisMonth', c.onLeaveThisMonth, '#/leave', 'st-leave'],
    ['unmarkedToday', c.unmarkedToday, `#/attendance-tool?date=${d.today}`, ''],
    ['pendingLeaveRequests', c.pendingLeaveRequests, '#/leave', 'st-warn'],
    ['lateToday', c.lateToday, `#/attendance?from=${d.today}&to=${d.today}`, ''],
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
    <div class="checklist">${['setupStep1', 'setupStep2', 'setupStep3', 'setupStep4', 'setupStep5', 'setupStep6'].map((k) => `<label><input type="checkbox" disabled> ${esc(t(k))}</label>`).join('')}</div>
    <div class="row" style="margin-top:12px"><button class="btn primary" id="demo">${esc(t('loadDemo'))}</button><a class="btn" href="#/settings">${esc(t('settings'))}</a></div></div>` : '';
  m.innerHTML = head(t('dashboard'), `${S.settings.company_name ?? ''} · ${d.today}`) + setup +
    `<div class="grid cards" style="margin-bottom:14px">${cards.map(([k, v, href, cls]) => `<a class="card clickable kpi" href="${href}" style="color:inherit"><div class="label">${esc(t(k))}</div><div class="value ${cls}">${num(v)}</div></a>`).join('')}</div>
    <div class="grid cols-2">
      <div class="card"><h2>${esc(t('trend14'))}</h2><div class="bars">${bars}</div>
        <div class="legend">${order.map((s) => `<span title="${esc(attInfo(s)?.hint ?? '')}"><i style="background:${colors[s]}"></i><b>${esc(s)}</b> ${esc(statusText(s))}</span>`).join('')}</div></div>
      <div class="card"><h2>${esc(t('leaveByType'))}</h2>${d.byType.length ? d.byType.map((r) => `<div style="margin-bottom:10px"><div class="row" style="justify-content:space-between"><span>${esc(pick(r.name_en, r.name_ar))}</span><span class="num">${num(r.n)}</span></div><div class="hbar"><div style="width:${(r.n / maxType) * 100}%;background:${esc(r.color)}"></div></div></div>`).join('') : `<div class="muted">${esc(t('noData'))}</div>`}</div>
    </div>`;
  $('#demo')?.addEventListener('click', async () => { try { await post('/demo'); toast(t('hasDemo')); S.meta = await get('/meta'); refresh(); } catch (e) { fail(e); } });
}

// ---------- employees ----------
export async function pageEmployees(m, q) {
  const f = { q: q.q ?? '', status: q.status ?? 'all', departmentId: q.departmentId ?? '' };
  const data = await get('/employees?' + qs(f));
  m.innerHTML = head(t('employees'), t('organization'), `${exportLink('employees', f)}<button class="btn primary" id="new-emp">＋ ${esc(t('newEmployee'))}</button>`) +
    `<div class="filters">
      ${field(t('search'), `<input type="search" id="fq" value="${esc(f.q)}" placeholder="${esc(t('searchPeople'))}" aria-label="${esc(t('searchPeople'))}">`)}
      ${field(t('status'), `<select id="fs">${opts([{ v: 'all', l: t('allStatuses') }, ...['Active', 'Inactive', 'Suspended', 'On Notice', 'Left'].map((s) => ({ v: s, l: statusText(s) }))], 'v', (r) => r.l, f.status)}</select>`)}
      ${field(t('department'), `<select id="fd">${opts(S.meta.departments, 'id', deptName, f.departmentId, t('allDepartments'))}</select>`)}
    </div>
    <div class="muted small" style="margin-bottom:8px">${num(data.total)} ${esc(t('employees').toLowerCase())}</div>
    ${data.rows.length ? `<div class="table-wrap" data-api="/employees"><table><thead><tr><th>${esc(t('employeeId'))}</th><th>${esc(t('name'))}</th><th>${esc(t('department'))}</th><th>${esc(t('designation'))}</th><th>${esc(t('status'))}</th><th>${esc(t('maritalStatus'))}</th><th>${esc(t('joiningDate'))}</th></tr></thead><tbody>
      ${data.rows.map((e) => `<tr data-id="${e.id}"><td class="num"><a href="#/employees/${e.id}">${esc(e.employee_number)}</a></td><td><a href="#/employees/${e.id}">${esc(empName(e))}</a></td><td>${esc(pick(e.department_en ?? '', e.department_ar))}</td><td>${esc(pick(e.designation_en ?? '', e.designation_ar))}</td><td>${chip(e.status)}</td><td>${e.marital_status ? esc(t(e.marital_status === 'Married' ? 'married' : 'single')) : '<span class="muted">—</span>'}</td><td class="num">${fmtDate(e.joining_date)}</td></tr>`).join('')}
    </tbody></table></div>` : empty(t('noEmployees'), t('noEmployeesHint'), `<div class="cta"><button class="btn primary" id="new-emp2">＋ ${esc(t('newEmployee'))}</button>${!S.meta.hasData ? ` <button class="btn" id="demo2">${esc(t('loadDemo'))}</button>` : ''}</div>`)}`;
  const go = () => { location.hash = '#/employees?' + qs({ q: $('#fq').value.trim(), status: $('#fs').value, departmentId: $('#fd').value }); };
  $('#fq').addEventListener('change', go);
  $('#fs').addEventListener('change', go);
  $('#fd').addEventListener('change', go);
  $('#new-emp').onclick = () => employeeForm();
  $('#new-emp2')?.addEventListener('click', () => employeeForm());
  $('#demo2')?.addEventListener('click', async () => { try { await post('/demo'); S.meta = await get('/meta'); refresh(); } catch (e) { fail(e); } });
}

/** Department combobox: type to filter, Enter/click to pick, or create a new one inline. */
function deptCombo(currentId) {
  const d = currentId ? S.meta.departments.find((x) => x.id === currentId) : null;
  return `<div class="combo" data-combo>
    <label class="field"><span>${esc(t('department'))}</span>
    <input type="text" class="combo-input" autocomplete="off" role="combobox" aria-expanded="false" aria-autocomplete="list" aria-controls="dept-list" value="${esc(d ? deptName(d) : '')}"></label>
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
    <div style="grid-column:1/-1" class="row"><button class="btn primary" type="submit">${esc(t('create'))}</button><button class="btn" type="button" data-close>${esc(t('cancel'))}</button></div></form>`;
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
  const html = `<form id="emp-form" class="form-grid">
    ${field(t('employeeId'), `<input name="employeeNumber" value="${esc(e.employee_number ?? '')}" placeholder="${esc(t('autoNumber'))}">`)}
    ${field(t('status'), `<select name="status">${opts(['Active', 'Inactive', 'Suspended', 'On Notice', 'Left'].map((s) => ({ v: s, l: statusText(s) })), 'v', (r) => r.l, e.status ?? 'Active')}</select>`)}
    ${field(t('maritalStatus'), `<select name="maritalStatus">${opts([{ v: '', l: '—' }, { v: 'Single', l: t('single') }, { v: 'Married', l: t('married') }], 'v', (r) => r.l, e.marital_status ?? '')}</select>`)}
    ${field(t('title'), `<input name="title" value="${esc(e.title ?? '')}">`)}
    ${field(t('firstName'), `<input name="firstName" required value="${esc(e.first_name ?? '')}">`, true)}
    ${field(t('middleName'), `<input name="middleName" value="${esc(e.middle_name ?? '')}">`)}
    ${field(t('lastName'), `<input name="lastName" value="${esc(e.last_name ?? '')}">`)}
    ${field(t('familyName'), `<input name="familyName" value="${esc(e.family_name ?? '')}">`)}
    ${field(t('fullNameAr'), `<input name="fullNameAr" dir="rtl" value="${esc(e.full_name_ar ?? '')}">`)}
    ${deptCombo(e.department_id)}
    ${field(t('branch'), `<select name="branchId">${opts(m.branches, 'id', (r) => pick(r.name_en, r.name_ar), e.branch_id, '—')}</select>`)}
    ${field(t('designation'), `<select name="designationId">${opts(m.designations, 'id', (r) => pick(r.name_en, r.name_ar), e.designation_id, '—')}</select>`)}
    ${field(t('reportsTo'), `<select name="reportsToId">${opts(others, 'id', who, e.reports_to_id, '—')}</select>`)}
    ${field(t('leaveApprover'), `<select name="leaveApproverId">${opts(others, 'id', who, e.leave_approver_id, '—')}</select>`)}
    ${field(t('holidayList'), `<select name="holidayListId">${opts(m.holidayLists, 'id', (r) => r.name, e.holiday_list_id, '—')}</select>`)}
    ${field(t('joiningDate'), `<input type="date" name="joiningDate" required value="${esc(e.joining_date ?? m.today)}">`, true)}
    ${field(t('relievingDate'), `<input type="date" name="relievingDate" value="${esc(e.relieving_date ?? '')}">`)}
    ${field(t('email'), `<input type="email" name="email" value="${esc(e.email ?? '')}">`)}
    ${field(t('phone'), `<input name="phone" value="${esc(e.phone ?? '')}">`)}
    ${field(t('deviceId'), `<input name="deviceId" value="${esc(e.device_id ?? '')}">`)}
    <div style="grid-column:1/-1" class="row"><button class="btn primary" type="submit">${esc(t('save'))}</button><button class="btn" type="button" data-close>${esc(t('cancel'))}</button></div>
  </form>`;
  modal(emp ? `${t('edit')}: ${empName(e)}` : t('newEmployee'), html, {
    wide: true,
    onMount: (ov, close) => {
      mountCombo(ov);
      $('#emp-form', ov).onsubmit = async (ev) => {
        ev.preventDefault();
        const body = formValues(ev.target);
        for (const k of ['reportsToId', 'leaveApproverId', 'holidayListId', 'branchId', 'designationId', 'departmentId']) body[k] = body[k] ? Number(body[k]) : null;
        if (!body.employeeNumber) delete body.employeeNumber;
        try {
          if (emp) await put(`/employees/${e.id}`, body); else await post('/employees', body);
          S.meta = await get('/meta');
          toast(t('save') + ' ✓');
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
  const body = {
    overview: `<div class="card"><div class="form-grid">${[
      [t('employeeId'), esc(e.employee_number)], [t('status'), chip(e.status)], [t('maritalStatus'), e.marital_status ? esc(t(e.marital_status === 'Married' ? 'married' : 'single')) : '—'], [t('department'), esc(dept ? deptName(dept) : '')],
      [t('branch'), esc(branch ? pick(branch.name_en, branch.name_ar) : '')], [t('designation'), esc(desig ? pick(desig.name_en, desig.name_ar) : '')],
      [t('joiningDate'), fmtDate(e.joining_date)], [t('relievingDate'), fmtDate(e.relieving_date)], [t('email'), esc(e.email)], [t('phone'), esc(e.phone)], [t('deviceId'), esc(e.device_id)],
    ].map(([k, v]) => `<div><div class="muted small">${esc(k)}</div><div>${v || '—'}</div></div>`).join('')}</div></div>`,
    attendance: p.attendance.length ? `<div class="table-wrap"><table><thead><tr><th>${esc(t('date'))}</th><th>${esc(t('status'))}</th><th>${esc(t('source'))}</th><th>${esc(t('notes'))}</th></tr></thead><tbody>${p.attendance.map((a) => `<tr><td class="num">${fmtDate(a.att_date)}</td><td>${chip(a.status)}${a.remaining_half_status ? ' → ' + chip(a.remaining_half_status) : ''}</td><td>${esc(a.source)}</td><td>${esc(a.notes)}</td></tr>`).join('')}</tbody></table></div>` : empty(t('noData')),
    leave: `<div class="table-wrap"><table><thead><tr><th>${esc(t('leaveTypeLbl'))}</th><th>${esc(t('total'))}</th><th>${esc(t('used'))}</th><th>${esc(t('expired'))}</th><th>${esc(t('pending'))}</th><th>${esc(t('balance'))}</th><th>${esc(t('available'))}</th></tr></thead><tbody>${p.leaveSummary.map((r) => `<tr><td><span class="swatch" style="background:${esc(r.color)}"></span>${esc(pick(r.nameEn, r.nameAr))}</td><td class="num">${num(r.total)}</td><td class="num">${num(r.used)}</td><td class="num">${num(r.expired)}</td><td class="num">${num(r.pending)}</td><td class="num">${num(r.balance)}</td><td class="num">${num(r.available)}</td></tr>`).join('')}</tbody></table></div>`,
    ledger: ledgerTable(p.ledger),
    activity: p.activity.length ? `<div class="table-wrap"><table><tbody>${p.activity.map((a) => `<tr><td class="num">${esc(String(a.at).replace('T', ' ').slice(0, 19))}</td><td>${esc(a.action)}</td><td class="small muted">${esc(a.detail)}</td></tr>`).join('')}</tbody></table></div>` : empty(t('noActivity')),
  };
  m.innerHTML = head(empName(e), `${esc(t('employees'))} · ${esc(e.employee_number)}`,
    `<button class="btn" id="edit-emp">${esc(t('edit'))}</button><button class="btn danger" id="del-emp">${esc(t('delete'))}</button><button class="btn primary" id="apply-leave">＋ ${esc(t('newApplication'))}</button>`) +
    `<div class="tabs" role="tablist">${tabs.map((k) => `<button role="tab" aria-selected="${k === current}" data-tab="${k}">${esc(labels[k])}</button>`).join('')}</div>
    <div role="tabpanel">${body[current]}</div>`;
  $$('[data-tab]', m).forEach((b) => { b.onclick = () => { location.hash = `#/employees/${id}/${b.dataset.tab}`; }; });
  $('#edit-emp').onclick = () => employeeForm(e);
  $('#apply-leave').onclick = () => { location.hash = `#/leave/new?employeeId=${e.id}`; };
  $('#del-emp').onclick = async () => {
    if (!confirm(t('confirmDelete'))) return;
    try { await del(`/employees/${e.id}`); toast(t('delete') + ' ✓'); location.hash = '#/employees'; }
    catch (err) { modal(t('deleteBlocked'), `<div class="notice warn">${esc(err.message)}</div><p class="small muted">${esc(t('suggestInactive'))}</p>`, { footer: `<button class="btn" data-close>${esc(t('close'))}</button>` }); }
  };
}

export function ledgerTable(rows) {
  if (!rows.length) return empty(t('noData'));
  return `<div class="table-wrap"><table><thead><tr><th>${esc(t('date'))}</th><th>${esc(t('employee'))}</th><th>${esc(t('leaveTypeLbl'))}</th><th>${esc(t('txType'))}</th><th>${esc(t('from'))}</th><th>${esc(t('to'))}</th><th>${esc(t('days'))}</th><th>${esc(t('runningBalance'))}</th></tr></thead><tbody>
  ${rows.map((r) => `<tr><td class="num">${fmtDate(String(r.created_at).slice(0, 10))}</td><td>${esc(r.employee_name ?? '')}</td><td>${esc(pick(r.type_en, r.type_ar))}</td><td>${esc(String(r.transaction_type).replace(/_/g, ' '))}</td><td class="num">${fmtDate(r.from_date)}</td><td class="num">${fmtDate(r.to_date)}</td><td class="num" style="color:${r.leaves < 0 ? 'var(--absent)' : 'var(--present)'}">${r.leaves > 0 ? '+' : ''}${num(r.leaves)}</td><td class="num"><strong>${num(r.running_balance)}</strong></td></tr>`).join('')}
  </tbody></table></div>`;
}

// ---------- organisation ----------
export async function pageDepartments(m) {
  const deps = S.meta.departments;
  m.innerHTML = head(t('departments'), t('organization')) +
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
      <div style="grid-column:1/-1" class="row"><button class="btn primary" type="submit">${esc(t('save'))}</button><button class="btn" type="button" data-close>${esc(t('cancel'))}</button></div></form>`;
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
  $$('[data-dd]', m).forEach((b) => { b.onclick = async () => { if (!confirm(t('confirmDelete'))) return; try { await del(`/departments/${b.dataset.dd}`); S.meta = await get('/meta'); refresh(); } catch (e) { fail(e); } }; });
}

export function pageSimpleMaster(kind) {
  return async (m) => {
    const rows = kind === 'branches' ? S.meta.branches : S.meta.designations;
    const label = t(kind);
    m.innerHTML = head(label, t('organization')) +
      `<div class="grid cols-2"><section class="card"><h2>${esc(label)}</h2>${rows.length ? `<ul style="list-style:none;padding:0;margin:0">${rows.map((r) => `<li class="row" style="justify-content:space-between;padding:6px 0;border-bottom:1px solid var(--border)"><span>${esc(r.name_en)}</span><span dir="rtl" class="muted">${esc(r.name_ar)}</span><span class="row"><button class="btn sm" data-me="${r.id}">${esc(t('edit'))}</button><button class="btn sm danger" data-md="${r.id}">${esc(t('delete'))}</button></span></li>`).join('')}</ul>` : empty(t('noData'))}</section>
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
        <div style="grid-column:1/-1" class="row"><button class="btn primary" type="submit">${esc(t('save'))}</button><button class="btn" type="button" data-close>${esc(t('cancel'))}</button></div></form>`;
      modal(`${t('edit')}: ${r.name_en}`, html, { onMount: (ov, close) => {
        $('#mfe', ov).onsubmit = async (e) => {
          e.preventDefault();
          try { await put(`/${kind}/${r.id}`, formValues(e.target)); S.meta = await get('/meta'); toast(t('save') + ' ✓'); close(); refresh(); } catch (err) { fail(err); }
        };
      }});
    }; });
    $$('[data-md]', m).forEach((b) => { b.onclick = async () => { if (!confirm(t('confirmDelete'))) return; try { await del(`/${kind}/${b.dataset.md}`); S.meta = await get('/meta'); toast(t('deleted') + ' ✓'); refresh(); } catch (e) { fail(e); } }; });
  };
}

export async function pageHolidays(m, q) {
  const lists = await get('/holiday-lists');
  const sel = q.list ? Number(q.list) : lists[0]?.id;
  const hol = sel ? await get(`/holiday-lists/${sel}/holidays`) : [];
  const cur = lists.find((x) => x.id === sel);
  const weekday = (raw) => JSON.parse(raw || '[]').map((d) => wkName(d)).join(', ') || '—';
  m.innerHTML = head(t('holidays'), t('organization')) +
    `<div class="grid cols-2">
      <section class="card"><h2>${esc(t('holidays'))}</h2>
        ${lists.length ? `<div class="table-wrap" style="border:none" data-api="/holiday-lists"><table><tbody>${lists.map((l) => `<tr data-id="${l.id}" class="${l.id === sel ? 'sel' : ''}"><td><a href="#/org/holidays?list=${l.id}">${esc(l.name)}</a></td><td class="num small">${fmtDate(l.from_date)} → ${fmtDate(l.to_date)}</td><td class="small muted">${esc(t('weeklyOffs'))}: ${esc(weekday(l.weekly_off))}</td><td class="num">${l.holiday_count}</td><td><button class="btn sm danger" data-dl="${l.id}">${esc(t('delete'))}</button></td></tr>`).join('')}</tbody></table></div>` : empty(t('noData'))}
        ${cur ? `<div class="row" style="justify-content:space-between;margin-top:16px"><h2 style="margin:0">${esc(cur.name)}</h2><button class="btn sm" id="edit-list">${esc(t('editList'))}</button></div>${hol.length ? `<div class="table-wrap" style="border:none" data-api="/holidays"><table><tbody>${hol.map((h) => `<tr data-id="${h.id}"><td class="num">${fmtDate(h.holiday_date)}</td><td>${esc(pick(h.description_en, h.description_ar))}</td><td>${h.is_optional ? `<span class="chip st-neutral">${esc(t('optional'))}</span>` : ''}</td><td><button class="btn sm danger" data-dh="${h.id}">${esc(t('delete'))}</button></td></tr>`).join('')}</tbody></table></div>` : `<div class="muted">${esc(t('noData'))}</div>`}` : ''}
      </section>
      <div class="grid" style="align-content:start">
        <form class="card form-grid" id="hl">
          <h2 style="grid-column:1/-1">${esc(t('create'))}: ${esc(t('holidayList'))}</h2>
          ${field(t('listName'), `<input name="name" required>`, true)}
          ${field(t('from'), `<input type="date" name="fromDate" required value="${S.meta.today.slice(0, 4)}-01-01">`, true)}
          ${field(t('to'), `<input type="date" name="toDate" required value="${S.meta.today.slice(0, 4)}-12-31">`, true)}
          <fieldset style="grid-column:1/-1;border:none;padding:0"><legend class="muted small">${esc(t('weeklyOffs'))}</legend><div class="row">${[0, 1, 2, 3, 4, 5, 6].map((d) => `<label class="check"><input type="checkbox" class="wo" value="${d}" ${d === 0 || d === 6 ? 'checked' : ''}> ${esc(wkName(d))}</label>`).join('')}</div></fieldset>
          <div style="grid-column:1/-1"><button class="btn primary" type="submit">${esc(t('create'))}</button></div></form>
        ${cur ? `<form class="card form-grid" id="hd">
          <h2 style="grid-column:1/-1">${esc(t('add'))}: ${esc(t('holidayDate'))}</h2>
          ${field(t('holidayDate'), `<input type="date" name="date" required>`, true)}
          ${field(t('holidayName') + ' (EN)', `<input name="descriptionEn" required>`, true)}
          ${field(t('holidayName') + ' (AR)', `<input name="descriptionAr" dir="rtl">`)}
          <label class="check"><input type="checkbox" name="isOptional"> ${esc(t('optional'))}</label>
          <div style="grid-column:1/-1"><button class="btn primary" type="submit">${esc(t('add'))}</button></div></form>` : ''}
      </div></div>`;
  $('#hl').onsubmit = async (e) => {
    e.preventDefault();
    const v = formValues(e.target);
    const weeklyOff = $$('.wo', e.target).filter((x) => x.checked).map((x) => Number(x.value));
    try { const l = await post('/holiday-lists', { name: v.name, fromDate: v.fromDate, toDate: v.toDate, weeklyOff }); toast(t('create') + ' ✓'); location.hash = `#/org/holidays?list=${l.id}`; } catch (err) { fail(err); }
  };
  $('#hd')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    try { await post(`/holiday-lists/${sel}/holidays`, formValues(e.target)); toast(t('add') + ' ✓'); refresh(); } catch (err) { fail(err); }
  });
  $('#edit-list')?.addEventListener('click', () => {
    if (!cur) return;
    const offs = JSON.parse(cur.weekly_off || '[]');
    const html = `<form id="hle" class="form-grid">
      ${field(t('listName'), `<input name="name" required value="${esc(cur.name)}">`, true)}
      ${field(t('from'), `<input type="date" name="fromDate" required value="${esc(cur.from_date)}">`, true)}
      ${field(t('to'), `<input type="date" name="toDate" required value="${esc(cur.to_date)}">`, true)}
      <fieldset style="grid-column:1/-1;border:none;padding:0"><legend class="muted small">${esc(t('weeklyOffs'))}</legend><div class="row">${[0, 1, 2, 3, 4, 5, 6].map((d) => `<label class="check"><input type="checkbox" class="ewo" value="${d}" ${offs.includes(d) ? 'checked' : ''}> ${esc(wkName(d))}</label>`).join('')}</div></fieldset>
      <div style="grid-column:1/-1" class="row"><button class="btn primary" type="submit">${esc(t('save'))}</button><button class="btn" type="button" data-close>${esc(t('cancel'))}</button></div></form>`;
    modal(`${esc(t('editList'))}: ${cur.name}`, html, { onMount: (ov, close) => {
      $('#hle', ov).onsubmit = async (e) => {
        e.preventDefault();
        const v = formValues(e.target);
        const weeklyOff = $$('.ewo', e.target).filter((x) => x.checked).map((x) => Number(x.value));
        try { await put(`/holiday-lists/${cur.id}`, { name: v.name, fromDate: v.fromDate, toDate: v.toDate, weeklyOff }); toast(t('save') + ' ✓'); close(); refresh(); } catch (err) { fail(err); }
      };
    }});
  });
  $$('[data-dl]', m).forEach((b) => { b.onclick = async () => { if (!confirm(t('confirmDelete'))) return; try { await del(`/holiday-lists/${b.dataset.dl}`); location.hash = '#/org/holidays'; } catch (e) { fail(e); } }; });
  $$('[data-dh]', m).forEach((b) => { b.onclick = async () => { try { await del(`/holidays/${b.dataset.dh}`); refresh(); } catch (e) { fail(e); } }; });
}
