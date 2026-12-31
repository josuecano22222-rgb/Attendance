import { S, $, $$, t, esc, num, fmtDate, pick, empLabel, deptName, norm, get, post, put, del, refresh, toast, fail, modal, formValues, opts, field, empty, head, exportLink, chip, statusText, qs, ic, confirmAction, crumbLink, cappedNotice } from './core.js';
import { ledgerTable } from './pages-people.js';

// ---------- applications board ----------
export async function pageLeaveList(m, q) {
  const apps = await get('/leave-applications');
  const cols = ['Open', 'Approved', 'Rejected', 'Cancelled'];
  const card = (a) => `<div class="kcard" id="app-${a.id}">
    <div class="row" style="justify-content:space-between"><span class="t">${esc(empLabel(a))}</span>${chip(a.status)}</div>
    <div class="small"><span class="swatch" style="background:${esc(a.color)}"></span>${esc(pick(a.type_en, a.type_ar))} · <span class="num">${fmtDate(a.from_date)} → ${fmtDate(a.to_date)}</span></div>
    <div class="small muted">${num(a.total_days)} ${esc(t('days'))}${a.half_day ? ` · ${esc(t('halfDay'))} ${fmtDate(a.half_day_date)}` : ''}${a.comp_credit_id ? ` · <span class="chip st-ok">${esc(t('compCreditBadge'))}</span>` : ''} · #${a.id}</div>
    ${a.approver_name ? `<div class="small muted">${esc(t('approver'))}: ${esc(a.approver_name)}</div>` : ''}
    ${a.reason ? `<div class="small" style="margin-top:4px">${esc(a.reason)}</div>` : ''}
    <div class="acts">
      ${a.status === 'Open' ? `<button class="btn sm primary" data-act="approve" data-id="${a.id}">${esc(t('approve'))}</button><button class="btn sm danger" data-act="reject" data-id="${a.id}">${esc(t('reject'))}</button>` : ''}
      ${a.status === 'Approved' ? `<button class="btn sm" data-act="cancel" data-id="${a.id}">${esc(t('cancelLeave'))}</button>` : ''}
      <a class="btn sm" href="#/leave/ledger?employeeId=${a.employee_id}">${esc(t('viewLedger'))}</a>
    </div></div>`;
  m.innerHTML = head(t('leaveApplications'), crumbLink(t('leave'), '#/leave'), `${exportLink('leave-applications', {})}<a class="btn primary icon-btn" href="#/leave/new" aria-label="${esc(t('newApplication'))}" data-tip="${esc(t('newApplication'))}">${ic('file-plus')}</a>`) +
    `${apps.length === 1000 ? cappedNotice(1000) : ''}<div class="kanban" role="list">${cols.map((c) => {
      const items = apps.filter((a) => a.status === c);
      return `<section class="kcol" role="listitem" aria-label="${esc(statusText(c))}"><h3>${esc(statusText(c))} <span class="chip st-neutral">${items.length}</span></h3>${items.map(card).join('') || `<div class="muted small" style="padding:8px">${esc(t('noData'))}</div>`}</section>`;
    }).join('')}</div>`;
  $$('[data-act]', m).forEach((b) => { b.onclick = () => decide(b.dataset.act, Number(b.dataset.id), apps.find((x) => x.id === Number(b.dataset.id))); });
  if (q.id) document.getElementById('app-' + q.id)?.scrollIntoView({ block: 'center' });
}

async function decide(act, id, a) {
  if (act === 'cancel') {
    if (!(await confirmAction(`${t('cancelLeave')}: ${empLabel(a)} · ${pick(a.type_en, a.type_ar)} (${fmtDate(a.from_date)} → ${fmtDate(a.to_date)})? ${t('cannotUndo')}`))) return;
    try { const r = await post(`/leave-applications/${id}/cancel`, {}); toast(`${t('cancelLeave')} ✓ · ${t('attendance')}: ${r.attendanceChanged ?? 0}`); refresh(); } catch (e) { fail(e); }
    return;
  }
  const empRow = S.meta.employees.find((x) => x.id === a.employee_id);
  const assignedId = a.approver_id ?? empRow?.leave_approver_id ?? '';
  const people = S.meta.employees.filter((e) => e.id !== a.employee_id && (!assignedId || e.id === assignedId));
  const html = `<form id="dec" class="grid" style="gap:12px">
    <div>${esc(empLabel(a))} · ${esc(pick(a.type_en, a.type_ar))} · ${fmtDate(a.from_date)} → ${fmtDate(a.to_date)} (${num(a.total_days)})</div>
    ${field(t('approver'), `<select name="approverId" required>${opts(people, 'id', (r) => empLabel(r), assignedId, t('noApprover'))}</select>`, true)}
    ${assignedId ? `<div class="small muted">${esc(t('assignedApproverOnly'))}</div>` : ''}
    ${field(act === 'reject' ? t('reasonToReject') : t('note'), `<textarea name="note" ${act === 'reject' ? 'required' : ''}></textarea>`, act === 'reject')}
    <div class="row" style="justify-content:flex-end"><button class="btn" type="button" data-close>${esc(t('cancel'))}</button><button class="btn ${act === 'reject' ? 'danger' : 'primary'}" type="submit">${esc(t(act))}</button></div></form>`;
  modal(`${t(act)}: ${empLabel(a)} — ${pick(a.type_en, a.type_ar)}`, html, {
    onMount: (ov, close) => {
      $('#dec', ov).onsubmit = async (e) => {
        e.preventDefault();
        const v = formValues(e.target);
        if (act === 'approve' && !v.approverId) return toast(t('noApprover'), 'err');
        try {
          await post(`/leave-applications/${id}/${act}`, { ...v, approverId: v.approverId ? Number(v.approverId) : undefined });
          toast(`${t(act)} ✓`);
          close();
          refresh();
        } catch (err) { fail(err); }
      };
    },
  });
}

// ---------- new application with live validation ----------
export async function pageLeaveNew(m, q) {
  const preset = q.employeeId ? Number(q.employeeId) : '';
  m.innerHTML = head(t('newApplication'), crumbLink(t('leave'), '#/leave'), `<a class="btn" href="#/leave">${esc(t('leaveApplications'))}</a>`) +
    `<div class="grid cols-2">
      <form class="card grid" id="lf" style="gap:12px" aria-label="${esc(t('newApplication'))}">
        ${field(t('employee'), `<select name="employeeId" id="le" required>${opts(S.meta.employees, 'id', (r) => empLabel(r), preset, t('employee'))}</select>`, true)}
        ${field(t('leaveTypeLbl'), `<select name="leaveTypeId" id="lt" required><option value="">${esc(t('selectLeaveType'))}</option></select>`, true)}
        <div id="alloc"><div class="muted">${esc(t('pickEmployee'))}</div></div>
        <div class="form-grid">
          ${field(t('from'), `<input type="date" name="fromDate" id="lfrom" required value="${S.meta.today}">`, true)}
          ${field(t('to'), `<input type="date" name="toDate" id="lto" required value="${S.meta.today}">`, true)}
          <label class="check" style="align-self:end"><input type="checkbox" name="halfDay" id="lhalf"> ${esc(t('halfDay'))}</label>
          <div id="hdwrap" hidden>${field(t('halfDayDate'), `<input type="date" name="halfDayDate" id="lhd">`)}</div>
        </div>
        ${field(t('reason'), `<textarea name="reason" maxlength="500"></textarea>`)}
        ${field(t('approver'), `<select name="approverId" id="lap">${opts(S.meta.employees, 'id', (r) => empLabel(r), '', t('noApprover'))}</select>`)}
        <div id="aplock" class="small muted" hidden>${esc(t('assignedApproverOnly'))}</div>
        <div id="compwrap" hidden>
          ${field(t('useCompCreditLbl'), `<select name="compCreditId" id="lcomp"><option value="">${esc(t('compCreditNone'))}</option></select>`)}
          <p class="small muted" id="compnote" hidden>${esc(t('compPaidNote'))}</p>
        </div>
        <div class="row" style="justify-content:flex-end;align-items:center"><span id="lwhy" class="small muted" role="status"></span><button class="btn primary" type="submit" id="lsub" disabled>${esc(t('submit'))}</button></div>
      </form>
      <aside class="card" id="lsum" aria-live="polite"><h2>${esc(t('summaryCard'))}</h2><div class="muted">${esc(t('pickEmployee'))}</div></aside>
    </div>`;
  let selectedType = null;
  let balancesCache = [];
  let compCredits = [];
  const presetComp = q.compCreditId ? Number(q.compCreditId) : null;
  const renderTypes = () => {
    const useComp = !!$('#lcomp')?.value;
    $('#lt').innerHTML = `<option value="">${esc(t('selectLeaveType'))}</option>` + balancesCache.map((b) => {
      const selectable = useComp ? b.eligible !== false : b.selectable;
      return `<option value="${b.leaveTypeId}" ${selectable ? '' : 'disabled'}>${esc(pick(b.nameEn, b.nameAr))} — ${num(b.available)} ${esc(t('available'))}${selectable ? '' : ` (${esc(b.eligibilityError ?? b.maritalError ?? t('notEligible'))})`}</option>`;
    }).join('');
  };
  const loadAlloc = async () => {
    const id = $('#le').value;
    selectedType = null;
    const lt = $('#lt');
    lt.innerHTML = `<option value="">${esc(t('selectLeaveType'))}</option>`;
    balancesCache = [];
    compCredits = [];
    $('#compwrap').hidden = true;
    $('#lcomp').innerHTML = `<option value="">${esc(t('compCreditNone'))}</option>`;
    // D03: only the employee's assigned approver may be chosen.
    const empRow = S.meta.employees.find((x) => String(x.id) === String(id));
    const assignedApproverId = empRow?.leave_approver_id ?? '';
    const approverPool = assignedApproverId ? S.meta.employees.filter((x) => x.id === assignedApproverId) : S.meta.employees;
    $('#lap').innerHTML = opts(approverPool, 'id', (r) => empLabel(r), assignedApproverId || '', t('noApprover'));
    $('#aplock').hidden = !assignedApproverId;
    if (!id) { $('#alloc').innerHTML = `<div class="muted">${esc(t('pickEmployee'))}</div>`; return refresh2(); }
    const balances = await get(`/employees/${id}/leave-summary`);
    balancesCache = balances;
    const settings = await get(`/employees/${id}/leave-settings`).catch(() => null);
    compCredits = (settings?.credits ?? []).filter((c) => Number(c.remaining_days ?? c.days) > 0);
    if (compCredits.length) {
      const srcKey = { on_leave: 'compSourceOnLeave', on_planned: 'compSourceOnPlanned', on_dayoff: 'compSourceOnDayoff' };
      $('#lcomp').innerHTML = `<option value="">${esc(t('compCreditNone'))}</option>` + compCredits.map((c) => `<option value="${c.id}">${num(Number(c.remaining_days ?? c.days))} ${esc(t('days'))} · ${esc(fmtDate(c.earned_date))} · ${esc(t(srcKey[c.source] ?? 'compSourceOnLeave'))}</option>`).join('');
      $('#compwrap').hidden = false;
      if (presetComp && compCredits.some((c) => c.id === presetComp)) $('#lcomp').value = String(presetComp);
    }
    renderTypes();
    $('#alloc').innerHTML = `<div class="table-wrap" style="border:none"><table aria-label="${esc(t('leaveBalances'))}"><thead><tr><th>${esc(t('leaveTypeLbl'))}</th><th>${esc(t('total'))}</th><th>${esc(t('used'))}</th><th>${esc(t('expired'))}</th><th>${esc(t('pending'))}</th><th>${esc(t('available'))}</th></tr></thead><tbody>
      ${balances.map((b) => `<tr data-type="${b.leaveTypeId}" class="${b.selectable ? '' : 'dim'}" title="${esc(b.eligibilityError ?? b.maritalError ?? '')}"><td><span class="swatch" style="background:${esc(b.color)}"></span>${esc(pick(b.nameEn, b.nameAr))}</td><td class="num">${num(b.total)}</td><td class="num">${num(b.used)}</td><td class="num">${num(b.expired)}</td><td class="num">${num(b.pending)}</td><td class="num" style="font-weight:700;color:${b.available > 0 || b.isLwp ? 'var(--present)' : 'var(--absent)'}">${num(b.available)}</td></tr>`).join('')}
    </tbody></table></div><div class="small muted">${esc(t('leaveBalances'))}</div>${balances.some((b) => b.eligible === false) ? `<div class="small muted" style="margin-top:6px">${esc(t('maritalRestrictedNote'))}</div>` : ''}`;
    refresh2();
  };
  let timer = null;
  const refresh2 = () => { clearTimeout(timer); timer = setTimeout(validateNow, 250); };
  const validateNow = async () => {
    const v = formValues($('#lf'));
    const sum = $('#lsum');
    $('#hdwrap').hidden = !v.halfDay;
    $('#compnote').hidden = !v.compCreditId;
    $('#lhd').required = !!v.halfDay;
    if (!v.employeeId || !v.leaveTypeId) {
      sum.innerHTML = `<h2>${esc(t('summaryCard'))}</h2><div class="muted">${esc(t('pickType'))}</div>`;
      $('#lsub').disabled = true;
      $('#lwhy').textContent = !v.employeeId ? t('pickEmployee') : t('selectLeaveType');
      return;
    }
    const body = { ...v, employeeId: Number(v.employeeId), leaveTypeId: Number(v.leaveTypeId), halfDayDate: v.halfDay ? v.halfDayDate : null, approverId: v.approverId ? Number(v.approverId) : null, compCreditId: v.compCreditId ? Number(v.compCreditId) : null };
    const r = await post('/leave-applications/validate', body);
    const counted = r.breakdown.filter((b) => b.value > 0).length;
    const chips = r.breakdown.map((b) => {
      const label = b.value === 0 ? t('dayWeekly') : b.value === 0.5 ? t('dayHalf') : t('dayCounted');
      return `<span class="${b.value === 0 ? 'ded' : ''}" title="${esc(b.reason ?? '')}">${esc(fmtDate(b.date))} · ${esc(label)}</span>`;
    }).join('');
    const before = r.balanceBefore - r.pending;
    sum.innerHTML = `<h2>${esc(t('summaryCard'))}</h2>
      <div class="kpi"><div class="label">${esc(t('days'))}</div><div class="value num">${num(r.days)}</div></div>
      <div class="small muted" style="margin:6px 0 10px">${esc(t('countedDays'))}: ${counted} · ${esc(t('skippedDays'))}: ${r.breakdown.length - counted}</div>
      <div class="days-chips" style="margin-bottom:12px">${chips}</div>
      <div class="grid" style="grid-template-columns:1fr 1fr;gap:8px">
        <div class="card" style="padding:10px"><div class="small muted">${esc(t('balanceBefore'))}</div><div class="num" style="font-size:18px;font-weight:700">${num(before)}</div></div>
        <div class="card" style="padding:10px"><div class="small muted">${esc(t('balanceAfter'))}</div><div class="num" style="font-size:18px;font-weight:700">${num(r.balanceAfter)}</div></div>
      </div>
      ${r.errors.length ? `<div class="notice err" style="margin-top:12px" role="alert"><strong>${esc(t('errors'))}</strong><ul style="margin:6px 0 0;padding-inline-start:18px">${r.errors.map((x) => `<li>${esc(x)}</li>`).join('')}</ul></div>` : ''}
      ${r.warnings.length ? `<div class="notice warn" style="margin-top:12px"><strong>${esc(t('warnings'))}</strong><ul style="margin:6px 0 0;padding-inline-start:18px">${r.warnings.map((x) => `<li>${esc(x)}</li>`).join('')}</ul></div>` : ''}`;
    if (!$('#lap').value && r.approverId) $('#lap').value = String(r.approverId);
    $('#lsub').disabled = r.errors.length > 0;
    $('#lwhy').textContent = r.errors.length ? r.errors[0] : '';
  };
  $('#le').addEventListener('change', loadAlloc);
  ['lfrom', 'lto', 'lhd', 'lhalf', 'lap'].forEach((id) => document.getElementById(id).addEventListener('change', refresh2));
  $('#lcomp').addEventListener('change', () => { renderTypes(); refresh2(); });
  $('#lf').addEventListener('input', refresh2);
  $('#lf').onsubmit = async (e) => {
    e.preventDefault();
    const v = formValues(e.target);
    try {
      const r = await post('/leave-applications', { ...v, employeeId: Number(v.employeeId), leaveTypeId: Number(v.leaveTypeId), approverId: v.approverId ? Number(v.approverId) : null, halfDayDate: v.halfDay ? v.halfDayDate : null, compCreditId: v.compCreditId ? Number(v.compCreditId) : null });
      toast(`${t('submit')} ✓ #${r.application.id} · ${num(r.application.total_days)} ${t('days')}`);
      location.hash = '#/leave';
    } catch (err) { fail(err); }
  };
  if (preset) await loadAlloc();
}

// ---------- ledger ----------
export async function pageLedger(m, q) {
  const f = { employeeId: q.employeeId ?? '', leaveTypeId: q.leaveTypeId ?? '' };
  const rows = await get('/leave-ledger?' + qs(f));
  m.innerHTML = head(t('ledger'), crumbLink(t('leave'), '#/leave'), `${exportLink('ledger', f)}`) +
    `<div class="filters">
      ${field(t('filterEmployee'), `<select id="lfe">${opts(S.meta.employees, 'id', (r) => empLabel(r), f.employeeId, t('allEmployees'))}</select>`)}
      ${field(t('leaveTypeLbl'), `<select id="lfl">${opts(S.meta.leaveTypes, 'id', (r) => pick(r.name_en, r.name_ar), f.leaveTypeId, t('allTypes'))}</select>`)}
      <button class="btn" id="lfb">${esc(t('filter'))}</button>
    </div>
    <p class="muted small">${esc(t('ledgerHint'))}</p>${ledgerTable(rows)}`;
  $('.table-wrap', m)?.setAttribute('data-tt-noexport', '');
  $('#lfb').onclick = () => { location.hash = '#/leave/ledger?' + qs({ employeeId: $('#lfe').value, leaveTypeId: $('#lfl').value }); };
}

// ---------- bulk allocation and assignments ----------
export async function pageBulk(m) {
  const types = S.meta.leaveTypes;
  const pols = S.meta.policies.filter((p) => p.status === 'Submitted');
  const yr = S.meta.today.slice(0, 4);
  m.innerHTML = head(t('bulkAllocation'), crumbLink(t('leave'), '#/leave')) +
    `<div class="grid cols-2">
      <form class="card grid" id="bf" style="gap:12px">
        <fieldset style="border:none;padding:0;margin:0"><legend class="muted small">${esc(t('mode'))}</legend>
          <label class="check"><input type="radio" name="mode" value="policy" checked> ${esc(t('byPolicy'))}</label>
          <label class="check"><input type="radio" name="mode" value="type"> ${esc(t('byType'))}</label></fieldset>
        <div class="form-grid" id="bpol">${field(t('policies'), `<select name="policyId">${opts(pols, 'id', (r) => r.name, '', '—')}</select>`)}</div>
        <div class="form-grid" id="btyp" hidden>${field(t('leaveTypeLbl'), `<select name="leaveTypeId">${opts(types, 'id', (r) => pick(r.name_en, r.name_ar), '', '—')}</select>`)}${field(t('days'), `<input type="number" name="days" min="0.5" step="0.5" value="5">`)}</div>
        <div class="form-grid">
          ${field(t('from'), `<input type="date" name="fromDate" value="${yr}-01-01" required>`, true)}
          ${field(t('to'), `<input type="date" name="toDate" value="${yr}-12-31" required>`, true)}
          ${field(t('department'), `<select name="departmentId">${opts(S.meta.departments, 'id', deptName, '', t('allDepartments'))}</select>`)}
        </div>
        <div class="row" style="justify-content:flex-end"><button class="btn" type="submit">${esc(t('preview'))}</button></div>
      </form>
      <section class="card" id="bres" aria-live="polite"><div class="muted">${esc(t('preview'))}</div></section>
    </div>
    <section class="card" style="margin-top:14px"><h2>${esc(t('assignments'))}</h2><div id="asg"></div></section>`;
  const syncMode = () => { const mode = $('input[name=mode]:checked', m).value; $('#bpol').hidden = mode !== 'policy'; $('#btyp').hidden = mode !== 'type'; };
  $$('input[name=mode]', m).forEach((r) => { r.onchange = syncMode; });
  $('#bf').onsubmit = async (e) => {
    e.preventDefault();
    const v = formValues(e.target);
    const body = { mode: v.mode, policyId: v.policyId ? Number(v.policyId) : null, leaveTypeId: v.leaveTypeId ? Number(v.leaveTypeId) : null, days: v.days, fromDate: v.fromDate, toDate: v.toDate, departmentId: v.departmentId ? Number(v.departmentId) : null };
    try {
      const p = await post('/leave-bulk/preview', body);
      const res = $('#bres');
      const amountText = (r) => v.mode === 'policy'
        ? r.amounts.map((a) => `${esc(pick(types.find((x) => x.id === a.leaveTypeId)?.name_en ?? '', types.find((x) => x.id === a.leaveTypeId)?.name_ar))}: <strong>${num(a.amount)}</strong>`).join(' · ')
          + (r.skippedTypes?.length ? ` <span class="muted small">· ${esc(t('skippedDays'))}: ${esc(r.skippedTypes.map((s) => types.find((x) => x.id === s.leaveTypeId)?.name_en ?? s.leaveTypeId).join(', '))}</span>` : '')
        : `<input type="number" class="bover" data-id="${r.id}" value="${r.amounts[0].amount}" min="0.5" step="0.5" style="width:90px" aria-label="${esc(t('days'))}">`;
      res.innerHTML = `<h2>${esc(t('preview'))}</h2>
        <div class="row"><span class="chip st-ok">${esc(t('eligible'))}: ${p.rows.length}</span><span class="chip st-neutral">${esc(t('excluded'))}: ${p.skipped.length}</span></div>
        ${p.rows.length ? `<div class="table-wrap" style="max-height:320px;margin-top:10px"><table><thead><tr><th><input type="checkbox" id="ball" checked aria-label="${esc(t('selectAll'))}"></th><th>${esc(t('employeeId'))}</th><th>${esc(t('title'))}</th><th>${esc(t('name'))}</th><th>${esc(t('days'))}</th>${v.mode === 'policy' ? `<th>${esc(t('joiningDate'))}</th>` : ''}</tr></thead><tbody>
          ${p.rows.map((r) => `<tr><td><input type="checkbox" class="bsel" value="${r.id}" checked></td><td class="num">${esc(r.employee_number)}</td><td>${r.title ? esc(r.title) : '<span class="muted">—</span>'}</td><td>${esc(r.name)}</td><td>${amountText(r)}</td>${v.mode === 'policy' ? `<td class="num">${fmtDate(r.start)}${r.prorated ? ' · ' + esc(t('prorated')) : ''}</td>` : ''}</tr>`).join('')}
        </tbody></table></div>
        <div class="row" style="margin-top:12px;justify-content:flex-end"><button class="btn primary" id="bgo">${esc(t('run'))}</button></div>` : `<div class="muted" style="margin-top:10px">${esc(t('nothingFound'))}</div>`}
        ${p.skipped.length ? `<details style="margin-top:12px"><summary>${esc(t('excluded'))} (${p.skipped.length})</summary><ul class="small">${p.skipped.map((s) => `<li>${esc(empLabel(s))} — ${esc(s.reason)}</li>`).join('')}</ul></details>` : ''}`;
      $('#ball')?.addEventListener('change', (ev) => $$('.bsel').forEach((b) => { b.checked = ev.target.checked; }));
      $('#bgo')?.addEventListener('click', async () => {
        const ids = $$('.bsel').filter((b) => b.checked).map((b) => Number(b.value));
        if (!ids.length) return toast(t('nothingSelected'), 'err');
        const overrides = Object.fromEntries($$('.bover').map((i) => [i.dataset.id, Number(i.value)]));
        try {
          const r = await post('/leave-bulk/commit', { ...body, employeeIds: ids, overrides });
          toast(`${t('bulkDone')}: ${r.created}`);
          res.innerHTML = `<div class="notice">${esc(t('bulkDone'))}: <strong>${r.created}</strong></div>`;
          S.meta = await get('/meta');
          loadAssignments();
        } catch (err) { fail(err); }
      });
    } catch (err) { fail(err); }
  };
  const loadAssignments = async () => {
    const asg = await get('/leave-policy-assignments');
    $('#asg').innerHTML = asg.length ? `<div class="table-wrap" style="border:none"><table><thead><tr><th>${esc(t('title'))}</th><th>${esc(t('employee'))}</th><th>${esc(t('policies'))}</th><th>${esc(t('period'))}</th><th>${esc(t('status'))}</th><th></th></tr></thead><tbody>${asg.map((a) => `<tr><td>${a.title ? esc(a.title) : '<span class="muted">—</span>'}</td><td>${esc(a.employee_name)}</td><td>${esc(a.policy_name)}</td><td class="num">${fmtDate(a.from_date)} → ${fmtDate(a.to_date)}</td><td>${esc(statusText(a.status))}</td><td>${a.status === 'Submitted' ? `<button class="btn sm danger" data-cancel="${a.id}">${esc(t('cancel'))}</button>` : ''}</td></tr>`).join('')}</tbody></table></div>` : `<div class="muted">${esc(t('noData'))}</div>`;
    $$('[data-cancel]', m).forEach((b) => { b.onclick = async () => { const a = asg.find((x) => String(x.id) === b.dataset.cancel); if (!(await confirmAction(`${t('cancel')}: ${a ? empLabel(a) : ''} · ${a ? a.policy_name : ''}? ${t('cannotUndo')}`))) return; try { await post(`/leave-policy-assignments/${b.dataset.cancel}/cancel`, {}); toast(t('cancel') + ' ✓'); loadAssignments(); } catch (e) { fail(e); } }; });
  };
  await loadAssignments();
}

// ---------- policies ----------
export async function pagePolicies(m) {
  const pols = await get('/leave-policies');
  const types = S.meta.leaveTypes;
  m.innerHTML = head(t('policies'), crumbLink(t('leave'), '#/leave'), `<button class="btn primary icon-btn" id="np" aria-label="${esc(t('create'))}" data-tip="${esc(t('create'))}">${ic('plus')}</button>`) +
    (pols.length ? `<div class="table-wrap"><table><thead><tr><th>${esc(t('policyName'))}</th><th>${esc(t('status'))}</th><th>${esc(t('rowsCount'))}</th><th></th></tr></thead><tbody>
    ${pols.map((p) => `<tr><td><strong>${esc(p.name)}</strong></td><td>${p.status === 'Submitted' ? `<span class="chip st-ok">${esc(t('submitted'))}</span>` : `<span class="chip st-warn">${esc(t('draft'))}</span>`}</td><td class="num">${p.row_count}</td><td class="actions">
      ${p.status === 'Draft' ? `<button class="btn sm" data-sub="${p.id}">${esc(t('submit'))}</button> <button class="btn sm" data-edit="${p.id}">${esc(t('edit'))}</button> <button class="btn sm danger" data-delp="${p.id}">${esc(t('delete'))}</button>` : `<button class="btn sm" data-rename="${p.id}">${esc(t('rename'))}</button> <button class="btn sm" data-assign="${p.id}">${esc(t('assignPolicy'))}</button>`}</td></tr>`).join('')}</tbody></table></div>` : empty(t('noData'))) +
    `<p class="muted small" style="margin-top:8px">${esc(t('rowsLocked'))}</p>`;
  const rowsEditor = (current = []) => `<div class="table-wrap" style="border:none"><table><thead><tr><th>${esc(t('leaveTypeLbl'))}</th><th>${esc(t('maxPerPeriod'))}</th><th>${esc(t('annualAllocation'))}</th><th>${esc(t('marriedAllocation'))}</th></tr></thead><tbody>${types.map((ty) => {
    const row = current.find((r) => r.leave_type_id === ty.id);
    return `<tr><td><label class="check"><input type="checkbox" data-pt="${ty.id}" ${row ? 'checked' : ''}> ${esc(pick(ty.name_en, ty.name_ar))}</label></td><td class="muted small">${esc(t('maxPerPeriod'))}: ${ty.max_leaves_per_period || '—'}</td><td><input type="number" min="0" step="0.5" data-pa="${ty.id}" value="${row ? row.annual_allocation : ''}" style="width:110px" aria-label="${esc(pick(ty.name_en, ty.name_ar))}"></td><td><input type="number" min="0" step="0.5" data-pm="${ty.id}" value="${row?.annual_allocation_married ?? ''}" placeholder="${esc(t('sameAsBase'))}" style="width:130px" aria-label="${esc(t('marriedAllocation'))}"></td></tr>`;
  }).join('')}</tbody></table></div>`;
  const collectRows = (root) => $$('[data-pt]', root).filter((c) => c.checked).map((c) => {
    const married = $(`[data-pm="${c.dataset.pt}"]`, root).value;
    return { leaveTypeId: Number(c.dataset.pt), annual: Number($(`[data-pa="${c.dataset.pt}"]`, root).value || 0), annualMarried: married === '' ? undefined : Number(married) };
  });
  $('#np').onclick = () => policyModal(null, rowsEditor, collectRows);
  $$('[data-sub]', m).forEach((b) => { b.onclick = async () => { try { await post(`/leave-policies/${b.dataset.sub}/submit`, {}); toast(t('submitted') + ' ✓'); refresh(); } catch (e) { fail(e); } }; });
  $$('[data-delp]', m).forEach((b) => { b.onclick = async () => { const p = pols.find((x) => String(x.id) === b.dataset.delp); if (!(await confirmAction(`${t('delete')} ${p ? p.name : ''}? ${t('cannotUndo')}`))) return; try { await del(`/leave-policies/${b.dataset.delp}`); toast(t('deleted') + ' ✓'); refresh(); } catch (e) { fail(e); } }; });
  $$('[data-edit]', m).forEach((b) => { b.onclick = async () => policyModal(await get(`/leave-policies/${b.dataset.edit}`), rowsEditor, collectRows); });
  $$('[data-rename]', m).forEach((b) => { b.onclick = () => policyModal(pols.find((x) => x.id === Number(b.dataset.rename)), rowsEditor, collectRows, true); });
  $$('[data-assign]', m).forEach((b) => { b.onclick = () => assignModal(Number(b.dataset.assign), pols.find((x) => x.id === Number(b.dataset.assign))?.name ?? ''); });
}

function policyModal(p, rowsEditor, collectRows, renameOnly = false) {
  const html = `<form id="pf" class="grid" style="gap:12px">
    ${field(t('policyName'), `<input name="name" required value="${esc(p?.name ?? '')}">`, true)}
    ${renameOnly ? `<div class="notice warn">${esc(t('rowsLocked'))}</div>` : `<div class="notice">${esc(t('policyRows'))}</div>${rowsEditor(p?.rows ?? [])}`}
    <div class="row" style="justify-content:flex-end"><button class="btn" type="button" data-close>${esc(t('cancel'))}</button><button class="btn primary" type="submit">${esc(t('save'))}</button></div></form>`;
  modal(p ? `${t('edit')}: ${p.name}` : `${t('create')}: ${t('policies')}`, html, {
    wide: true,
    onMount: (ov, close) => {
      $('#pf', ov).onsubmit = async (e) => {
        e.preventDefault();
        const body = { name: formValues(e.target).name };
        if (!renameOnly) body.rows = collectRows(ov);
        try {
          if (p) await put(`/leave-policies/${p.id}`, body); else await post('/leave-policies', body);
          toast(t('save') + ' ✓'); close(); refresh();
        } catch (err) { fail(err); }
      };
    },
  });
}

async function assignModal(policyId, policyName = '') {
  const yr = S.meta.today.slice(0, 4);
  const nameYear = (String(policyName).match(/\b(20\d{2})\b/) || [])[1];
  let lastYear = '';
  if (!nameYear) {
    try {
      const all = await get('/leave-policy-assignments');
      lastYear = all.filter((a) => a.policy_id === policyId).map((a) => String(a.from_date).slice(0, 4)).sort().pop() ?? '';
    } catch { /* the period stays editable below */ }
  }
  const defYear = nameYear || lastYear || yr;
  const html = `<form id="af2" class="form-grid">
    ${field(t('employee'), `<select name="employeeId" required>${opts(S.meta.employees, 'id', (r) => empLabel(r), '', '—')}</select>`, true)}
    ${field(t('from'), `<input type="date" name="fromDate" value="${defYear}-01-01" required>`, true)}
    ${field(t('to'), `<input type="date" name="toDate" value="${defYear}-12-31" required>`, true)}
    <label class="check" style="grid-column:1/-1"><input type="checkbox" id="afconfirm"> ${esc(t('confirmPeriod'))}</label>
    <div style="grid-column:1/-1" class="row"><button class="btn" type="button" data-close>${esc(t('cancel'))}</button><button class="btn primary" type="submit" id="afgo" disabled>${esc(t('assignPolicy'))}</button></div></form>`;
  modal(`${t('assignPolicy')}: ${policyName}`, html, {
    onMount: (ov, close) => {
      $('#afconfirm', ov).addEventListener('change', (e) => { $('#afgo', ov).disabled = !e.target.checked; });
      $('#af2', ov).onsubmit = async (e) => {
        e.preventDefault();
        const v = formValues(e.target);
        try { const r = await post('/leave-policy-assignments', { ...v, employeeId: Number(v.employeeId), policyId }); toast(`${t('assignPolicy')} ✓ (${r.allocations.length})`); close(); refresh(); } catch (err) { fail(err); }
      };
    },
  });
}

// ---------- leave types ----------
export async function pageLeaveTypes(m) {
  const types = await get('/leave-types');
  const scopeOf = (x) => ({
    employeeIds: (x?.employee_ids ?? x?.eligibility?.employeeIds ?? []).map(Number),
    departmentIds: (x?.department_ids ?? x?.eligibility?.departmentIds ?? []).map(Number),
  });
  const shortNames = (names) => (names.length > 3 ? `${names.slice(0, 3).join(', ')} +${names.length - 3}` : names.join(', '));
  const flags = (x) => {
    const s = scopeOf(x);
    const empNames = s.employeeIds.map((id) => { const e = S.meta.employees.find((r) => r.id === id); return e ? empLabel(e) : ''; }).filter(Boolean);
    const deptNames = s.departmentIds.map((id) => { const d = S.meta.departments.find((r) => r.id === id); return d ? deptName(d) : ''; }).filter(Boolean);
    return [
      s.employeeIds.length ? `${t('assignedEmployees')}: ${shortNames(empNames)}` : '',
      s.departmentIds.length ? `${t('assignedDepartments')}: ${shortNames(deptNames)}` : '',
      x.marital_eligibility && x.marital_eligibility !== 'Any' && `${t('maritalEligibility')}: ${t(x.marital_eligibility === 'Married' ? 'married' : 'single')}`,
      x.is_lwp && t('isLwp'), x.allow_negative && t('allowNegative'), x.allow_half_day && t('allowHalf'),
    ].filter(Boolean).join(' · ');
  };
  m.innerHTML = head(t('leaveTypes'), crumbLink(t('leave'), '#/leave'), `<button class="btn primary icon-btn" id="nt" aria-label="${esc(t('create'))}" data-tip="${esc(t('create'))}">${ic('plus')}</button>`) +
    `<div class="table-wrap" data-api="/leave-types"><table><thead><tr><th>${esc(t('nameEn'))}</th><th>${esc(t('nameAr'))}</th><th>${esc(t('maxPerPeriod'))}</th><th>${esc(t('maxContinuous'))}</th><th>${esc(t('applicableAfter'))}</th><th>${esc(t('leaveTypeAudience'))}</th><th>${esc(t('active'))}</th><th></th></tr></thead><tbody>
    ${types.map((x) => `<tr data-id="${x.id}"><td><span class="swatch" style="background:${esc(x.color)}"></span>${esc(x.name_en)}</td><td dir="rtl">${esc(x.name_ar)}</td><td class="num">${x.max_leaves_per_period || '—'}</td><td class="num">${x.max_continuous_days || '—'}</td><td class="num">${x.applicable_after_days || '—'}</td><td class="small">${esc(flags(x))}</td><td>${x.is_active ? chip('Active') : chip('Inactive')}</td><td class="actions"><button class="btn sm" data-et="${x.id}">${esc(t('edit'))}</button> <button class="btn sm danger" data-dt="${x.id}">${esc(t('delete'))}</button></td></tr>`).join('')}
    </tbody></table></div>`;
  const picker = (name, rows, labelFn, searchFn, selected) => `
    <label class="field"><span>${esc(labelFn.__label)}</span>
      <input type="search" class="scope-q" data-target="${esc(name)}" placeholder="${esc(t('searchPeople'))}" aria-label="${esc(t('pageSearch'))}">
      <span class="scope-picker">${rows.length ? rows.map((r) => `<label class="check" data-scope="${esc(name)}" data-search="${esc(norm(searchFn(r)))}"><input type="checkbox" name="${esc(name)}" value="${esc(r.id)}" ${selected.has(Number(r.id)) ? 'checked' : ''}> ${esc(labelFn(r))}</label>`).join('') : `<span class="muted small">${esc(t('noData'))}</span>`}</span>
    </label>`;
  const form = (x = {}) => {
    x = x ?? {}; // "create" passes null; default parameters only apply to undefined
    const curScope = scopeOf(x);
    const empLabelFn = (e) => empLabel(e);
    empLabelFn.__label = t('assignedEmployees');
    const deptLabel = (d) => deptName(d);
    deptLabel.__label = t('assignedDepartments');
    return `<form id="tf2" class="form-grid">
    ${field(t('nameEn'), `<input name="nameEn" required value="${esc(x.name_en ?? '')}">`, true)}
    ${field(t('nameAr'), `<input name="nameAr" dir="rtl" value="${esc(x.name_ar ?? '')}">`)}
    ${field(t('maxPerPeriod'), `<input type="number" min="0" step="0.5" name="maxLeavesPerPeriod" value="${x.max_leaves_per_period ?? 0}">`)}
    ${field(t('applicableAfter'), `<input type="number" min="0" name="applicableAfterDays" value="${x.applicable_after_days ?? 0}">`)}
    ${field(t('maxContinuous'), `<input type="number" min="0" name="maxContinuousDays" value="${x.max_continuous_days ?? 0}">`)}
    ${field(t('color'), `<input type="color" name="color" value="${esc(x.color ?? '#2563eb')}">`)}
    <label class="check"><input type="checkbox" name="isLwp" ${x.is_lwp ? 'checked' : ''}> ${esc(t('isLwp'))}</label>
    <label class="check"><input type="checkbox" name="allowNegative" ${x.allow_negative ? 'checked' : ''}> ${esc(t('allowNegative'))}</label>
    <label class="check"><input type="checkbox" name="allowHalfDay" ${x.allow_half_day === 0 ? '' : 'checked'}> ${esc(t('allowHalf'))}</label>
    <label class="check"><input type="checkbox" name="isActive" ${x.is_active === 0 ? '' : 'checked'}> ${esc(t('active'))}</label>
    <fieldset class="scope-box">
      <legend>${esc(t('leaveTypeAudience'))}</legend>
      ${field(t('maritalEligibility'), `<select name="maritalEligibility">${opts([{ v: 'Any', l: t('eligAny') }, { v: 'Single', l: t('single') }, { v: 'Married', l: t('married') }], 'v', (r) => r.l, x.marital_eligibility ?? 'Any')}</select>`)}
      <div class="form-grid" style="margin-top:8px">
        ${picker('employeeIds', S.meta.employees, empLabelFn, (e) => `${e.first_name} ${e.last_name} ${e.employee_number} ${e.full_name_ar ?? ''}`, new Set(curScope.employeeIds))}
        ${picker('departmentIds', S.meta.departments, deptLabel, (d) => `${d.name_en} ${d.name_ar ?? ''}`, new Set(curScope.departmentIds))}
      </div>
      <div class="small muted" style="margin-top:8px">${esc(t('audienceHint'))}</div>
    </fieldset>
    <div style="grid-column:1/-1" class="row"><button class="btn" type="button" data-close>${esc(t('cancel'))}</button><button class="btn primary" type="submit">${esc(t('save'))}</button></div></form>`;
  };
  const open = (x) => modal(x ? `${t('edit')}: ${x.name_en}` : `${t('create')}: ${t('leaveTypes')}`, form(x ?? {}), {
    wide: true,
    onMount: (ov, close) => {
      $$('.scope-q', ov).forEach((inp) => {
        inp.addEventListener('input', () => {
          const q = norm(inp.value.trim());
          $$(`[data-scope="${inp.dataset.target}"]`, ov).forEach((l) => { l.hidden = !!q && !l.dataset.search.includes(q); });
        });
      });
      $('#tf2', ov).onsubmit = async (e) => {
        e.preventDefault();
        const v = formValues(e.target);
        const body = {
          ...v,
          maxLeavesPerPeriod: Number(v.maxLeavesPerPeriod || 0), applicableAfterDays: Number(v.applicableAfterDays || 0), maxContinuousDays: Number(v.maxContinuousDays || 0),
          employeeIds: $$('input[name="employeeIds"]:checked', ov).map((i) => Number(i.value)),
          departmentIds: $$('input[name="departmentIds"]:checked', ov).map((i) => Number(i.value)),
        };
        try { if (x) await put(`/leave-types/${x.id}`, body); else await post('/leave-types', body); toast(t('save') + ' ✓'); close(); S.meta = await get('/meta'); refresh(); } catch (err) { fail(err); }
      };
    },
  });
  $('#nt').onclick = () => open(null);
  $$('[data-et]', m).forEach((b) => { b.onclick = () => open(types.find((x) => x.id === Number(b.dataset.et))); });
  $$('[data-dt]', m).forEach((b) => { b.onclick = async () => { const x = types.find((r) => String(r.id) === b.dataset.dt); if (!(await confirmAction(`${t('delete')} ${x ? x.name_en : ''}? ${t('cannotUndo')}`))) return; try { await del(`/leave-types/${b.dataset.dt}`); toast(t('deleted') + ' ✓'); S.meta = await get('/meta'); refresh(); } catch (e) { fail(e); } }; });
}

// ---------- block list ----------
export async function pageBlock(m) {
  const rows = await get('/leave-block-list');
  m.innerHTML = head(t('blockList'), crumbLink(t('leave'), '#/leave')) +
    `<div class="grid cols-2"><section class="card"><h2>${esc(t('blockList'))}</h2>${rows.length ? `<div class="table-wrap" style="border:none" data-api="/leave-block-list"><table><thead><tr><th>${esc(t('period'))}</th><th>${esc(t('department'))}</th><th>${esc(t('reason'))}</th><th></th></tr></thead><tbody>${rows.map((r) => `<tr data-id="${r.id}"><td class="num">${fmtDate(r.from_date)} → ${fmtDate(r.to_date)}</td><td>${esc(r.department_en ?? t('allDepartments'))}</td><td>${esc(r.reason)}</td><td><button class="btn sm danger" data-bd="${r.id}">${esc(t('delete'))}</button></td></tr>`).join('')}</tbody></table></div>` : empty(t('noData'))}</section>
    <form class="card form-grid" id="bl" style="align-content:start">
      ${field(t('blockedFrom'), `<input type="date" name="fromDate" required value="${S.meta.today}">`, true)}
      ${field(t('blockedTo'), `<input type="date" name="toDate" required value="${S.meta.today}">`, true)}
      ${field(t('department'), `<select name="departmentId">${opts(S.meta.departments, 'id', deptName, '', t('allDepartments'))}</select>`)}
      ${field(t('reason'), `<input name="reason">`)}
      <div style="grid-column:1/-1"><button class="btn primary" type="submit">${esc(t('add'))}</button></div></form></div>`;
  $('#bl').onsubmit = async (e) => {
    e.preventDefault();
    const v = formValues(e.target);
    try { await post('/leave-block-list', { ...v, departmentId: v.departmentId ? Number(v.departmentId) : null }); toast(t('save') + ' ✓'); refresh(); } catch (err) { fail(err); }
  };
  $$('[data-bd]', m).forEach((b) => { b.onclick = async () => { const r = rows.find((x) => String(x.id) === b.dataset.bd); if (!(await confirmAction(`${t('delete')} ${r ? `${fmtDate(r.from_date)} → ${fmtDate(r.to_date)}` : ''}? ${t('cannotUndo')}`))) return; try { await del(`/leave-block-list/${b.dataset.bd}`); refresh(); } catch (e) { fail(e); } }; });
}
