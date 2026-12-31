import { catalogue, attInfo } from './statuses.js';
import { S, $, $$, t, esc, num, fmtDate, pick, empName, empLabel, deptName, norm, get, post, put, del, refresh, toast, fail, modal, formValues, opts, field, empty, head, exportLink, chip, statusText, wkName, qs, ic, addDay, confirmAction, cappedNotice, crumbLink, sourceText, txText, activityText, fmtDateTime, sparkline, lineChart, donutChart, gaugeRing, stackedBars, chartLegend } from './core.js';

// ---------- dashboard ----------
export async function pageDashboard(m) {
  const [d, ins] = await Promise.all([get('/dashboard'), get('/reports/insights').catch(() => null)]);
  const c = d.cards;
  const k = ins?.kpis ?? {};
  const setup = !S.meta.hasData ? `<div class="card" style="margin-bottom:14px"><h2>${esc(t('setupGuide'))}</h2>
    <div class="checklist">${['setupStep1', 'setupStep2', 'setupStep4', 'setupStep5', 'setupStep6'].map((key) => `<label><input type="checkbox" disabled> ${esc(t(key))}</label>`).join('')}</div>
    <div class="row" style="margin-top:12px"><button class="btn primary" id="demo">${esc(t('loadDemo'))}</button><a class="btn" href="#/settings">${esc(t('settings'))}</a></div></div>` : '';

  // ---- hero KPI cards ----
  const pctPresent = k.activeEmployees ? Math.round((k.presentToday / k.activeEmployees) * 100) : 0;
  const sparkCard = (labelKey, value, href, colorVar, icon, series, subHtml) => `<a class="card clickable kpi2" href="${href}" style="--c:${colorVar}">
      <div class="k-top"><span class="k-lab">${esc(t(labelKey))}</span><span class="k-ic">${ic(icon)}</span></div>
      <div class="k-val">${num(value)}</div>
      ${series ? `<div class="k-spark">${sparkline(series, { color: colorVar })}</div>` : ''}
      <div class="k-sub">${subHtml}</div></a>`;
  const hero = `<div class="grid cards" style="margin-bottom:14px">
    <a class="card clickable kpi2" href="#/attendance?from=${d.today}&to=${d.today}&codes=P,L,TA,TC" style="--c:var(--present)">
      <div class="k-top"><div><div class="k-val">${num(c.presentToday)}</div><div class="k-lab">${esc(t('presentToday'))}</div></div>
      ${gaugeRing(pctPresent, { color: 'var(--present)', label: t('presentToday') })}</div>
      <div class="k-sub"><span>${esc(t('activeEmployees'))}: <b class="num">${num(k.activeEmployees ?? 0)}</b></span><span class="delta good">${esc(t('lateToday'))}: ${num(c.lateToday)}</span></div></a>
    ${sparkCard('absentToday', c.absentToday, `#/attendance?from=${d.today}&to=${d.today}&status=A`, 'var(--absent)', 'ban', ins?.days14.map((r) => r.absent), `<span>${esc(t('unmarkedToday'))}: <b class="num">${num(c.unmarkedToday)}</b></span>`)}
    ${sparkCard('onLeaveToday', c.onLeaveToday, `#/attendance?from=${d.today}&to=${d.today}&codes=LV`, 'var(--leave)', 'calendar-check', ins?.days14.map((r) => r.leave), `<span>${esc(t('onLeaveThisMonth'))}: <b class="num">${num(c.onLeaveThisMonth)}</b></span>`)}
    ${sparkCard('pendingLeaveRequests', c.pendingLeaveRequests, '#/leave', 'var(--half)', 'file-plus', null, `<span>${esc(t('dashCompSub'))}: <b class="num">${num(k.compCreditsAvailable ?? 0)}</b></span><span>${esc(t('dashPlannedSub'))}: <b class="num">${num(k.plannedNext7 ?? 0)}</b></span>`)}
  </div>`;

  const band = `<div class="card metrics" role="group" aria-label="${esc(t('dashboard'))}">${[
    ['clock-check', t('halfDayToday'), c.halfDayToday],
    ['check', t('lateToday'), c.lateToday],
    ['eye-off', t('unmarkedToday'), c.unmarkedToday],
    ['calendar-check', t('onLeaveThisMonth'), c.onLeaveThisMonth],
    ['refresh', t('dashCompSub'), k.compCreditsAvailable ?? 0],
  ].map(([icon, label, v]) => `<div class="metric"><span class="m-ic">${ic(icon)}</span><div class="m-val">${num(v)}</div><div class="m-lab">${esc(label)}</div></div>`).join('')}</div>`;

  // ---- fallback (insights unavailable): previous div-bar trend + by-type bars ----
  const order = catalogue().map((x) => x.code);
  const colors = Object.fromEntries(catalogue().map((x) => [x.code, x.color]));
  const totalOf = (r) => order.reduce((sum, key) => sum + (r[key] ?? 0), 0);
  const fallback = () => {
    const maxT = Math.max(1, ...d.trend.map(totalOf));
    const bars = d.trend.map((r) => {
      const segs = order.map((code) => {
        const v = r[code] ?? 0;
        return v ? `<div class="seg" title="${esc(statusText(code))}: ${v}" style="height:${(v / maxT) * 100}%;background:${colors[code]}"></div>` : '';
      }).join('');
      return `<a class="bar-col" href="#/attendance?from=${r.date}&to=${r.date}" aria-label="${esc(fmtDate(r.date))}"><div class="bar">${segs}</div><div class="bar-label">${esc(r.date.slice(8))}</div></a>`;
    }).join('');
    const maxType = Math.max(1, ...d.byType.map((x) => x.n));
    return `<div class="grid cols-2">
      <div class="card"><h2>${esc(t('trend14'))}</h2><div class="bars">${d.trend.every((r) => totalOf(r) === 0) ? `<div class="muted" style="padding:8px 0">${esc(t('noData'))}</div>` : bars}</div>
        <div class="legend">${order.map((code) => { const info = attInfo(code); return `<span title="${esc(info?.hint ?? '')}"><i style="background:${colors[code]}"></i><b>${esc(code)}</b> ${esc(S.lang === 'ar' ? (info?.ar ?? code) : (info?.en ?? code))}</span>`; }).join('')}</div></div>
      <div class="card"><h2>${esc(t('leaveByType'))}</h2>${d.byType.length ? d.byType.map((r) => `<div style="margin-bottom:10px"><div class="row" style="justify-content:space-between"><span>${esc(pick(r.name_en, r.name_ar))}</span><span class="num">${num(r.n)}</span></div><div class="hbar"><div style="width:${(r.n / maxType) * 100}%;background:${esc(r.color)}"></div></div></div>`).join('') : `<div class="muted">${esc(t('noData'))}</div>`}</div>
    </div>`;
  };

  // ---- infographic charts from /reports/insights ----
  const charts = () => {
    const catSeries = [
      { key: 'present', color: 'var(--present)', label: t('catPresent') },
      { key: 'absent', color: 'var(--absent)', label: t('catAbsent') },
      { key: 'half', color: 'var(--half)', label: t('catHalfDay') },
      { key: 'leave', color: 'var(--leave)', label: t('catOnLeave') },
      { key: 'other', color: 'var(--neutral)', label: t('catOther') },
    ];
    const stackDays = ins.days14.map((r) => ({
      label: r.date.slice(8), title: fmtDate(r.date), weekend: r.weekend,
      values: { present: r.present, absent: r.absent, half: r.half, leave: r.leave, other: r.other },
    }));
    const trendCard = `<section class="card chart-card"><h2>${esc(t('trend14'))}</h2><p class="chart-sub">${esc(t('dashTrendSub'))}</p>
      ${stackedBars(stackDays, catSeries)}
      ${chartLegend(catSeries.map((x) => ({ ...x, value: ins.days14.reduce((sum, r) => sum + (r[x.key] ?? 0), 0) })))}</section>`;

    const mixParts = order.map((code) => {
      const s = code;
      const info = attInfo(s);
      return { code, value: ins.byCode30[code] ?? 0, color: info?.color ?? '#999', label: `${code} · ${S.lang === 'ar' ? (info?.ar ?? s) : (info?.en ?? s)}` };
    }).filter((p) => p.value > 0);
    const markedTotal = mixParts.reduce((sum, p) => sum + p.value, 0);
    const mixLegend = mixParts.map((p) => {
      const pct = markedTotal ? Math.round((p.value / markedTotal) * 100) : 0;
      return `<div class="li"><i style="background:${esc(p.color)}"></i><span>${esc(p.label)}</span><span class="pct num">${pct}%</span><b class="num">${num(p.value)}</b></div>`;
    }).join('');
    const mixCard = `<section class="card chart-card"><h2>${esc(t('dashMixTitle'))}</h2><p class="chart-sub">${esc(t('dashMarkedDays'))}: ${num(markedTotal)}</p>
      <div class="donut-flex">${donutChart(mixParts, { centerTop: num(markedTotal), centerBottom: t('dashMarkedDays') })}<div class="chart-legend scroll-y scroll-sm" style="padding-inline-end:4px">${mixLegend || `<span class="muted">${esc(t('noData'))}</span>`}</div></div></section>`;

    const trendPts = ins.trend12w.map((w) => ({
      label: w.start.slice(5),
      title: `${fmtDate(w.start)} — ${t('catAbsent')}: ${w.absent}/${w.expected}`,
      v: w.rate,
    }));
    const absTrendCard = `<section class="card chart-card"><h2>${esc(t('dashAbsTrendTitle'))}</h2><p class="chart-sub">${esc(t('dashAbsTrendSub'))}</p>
      ${lineChart(trendPts, { color: 'var(--absent)', fmt: (v) => `${Math.round(v)}%` })}</section>`;

    const deptCard = `<section class="card chart-card"><h2>${esc(t('dashDeptTitle'))}</h2><p class="chart-sub">${esc(t('dashDeptSub'))}</p>
      ${ins.deptRates.length ? `<div class="scroll-y scroll-sm" style="padding-inline-end:4px">${ins.deptRates.map((r) => {
        const col = r.rate == null ? 'var(--neutral)' : r.rate >= 90 ? 'var(--present)' : r.rate >= 70 ? 'var(--half)' : 'var(--absent)';
        return `<div style="margin-bottom:11px"><div class="row" style="justify-content:space-between"><span>${esc(pick(r.name_en, r.name_ar))} <span class="muted small">(${num(r.employees)})</span></span><span class="num" style="color:${col};font-weight:700">${r.rate == null ? '—' : `${num(r.rate)}%`}</span></div>
        <div class="hbar hbar-lg" title="${esc(t('catPresent'))}: ${num(r.present)} · ${esc(t('catAbsent'))}: ${num(r.absent)}"><div style="width:${r.rate ?? 0}%;background:${col}"></div></div>
        <div class="muted small">${esc(t('catPresent'))} ${num(r.present)} · ${esc(t('catAbsent'))} ${num(r.absent)}</div></div>`;
      }).join('')}</div>` : `<div class="muted">${esc(t('noData'))}</div>`}</section>`;

    const shownTypes = ins.leaveTypes.filter((x) => x.granted > 0 || x.used > 0 || x.pending > 0);
    const maxGranted = Math.max(1, ...shownTypes.map((x) => x.granted));
    const leaveTypesCard = `<section class="card chart-card"><h2>${esc(t('dashLeaveTypesTitle'))}</h2><p class="chart-sub">${esc(t('dashLeaveTypesSub'))}</p>
      ${shownTypes.length ? shownTypes.map((r) => `<div style="margin-bottom:12px"><div class="row" style="justify-content:space-between"><span><span class="swatch" style="background:${esc(r.color)}"></span>${esc(pick(r.name_en, r.name_ar))}</span>
        <span class="num muted small">${esc(t('used'))} <b style="color:var(--ink)">${num(r.used)}</b> / ${num(r.granted)} ${esc(t('days'))}${r.pending ? ` · <span class="delta flat">${num(r.pending)} ${esc(t('pending'))}</span>` : ''}</span></div>
        <div class="hbar-dual" title="${esc(t('used'))}: ${num(r.used)} / ${num(r.granted)}"><div class="hd-used" style="width:${(r.used / maxGranted) * 100}%;background:${esc(r.color)}"></div></div></div>`).join('') : `<div class="muted">${esc(t('noData'))}</div>`}</section>`;

    const maxAbs = Math.max(1, ...ins.topAbsence.map((x) => x.days));
    const topCard = `<section class="card chart-card"><h2>${esc(t('dashTopAbsence'))}</h2><p class="chart-sub">${esc(t('dashAbsTrendSub'))}</p>
      ${ins.topAbsence.length ? `<div class="mini-list">${ins.topAbsence.map((x) => `<a class="mini-row" href="#/employees/${x.id}" style="color:inherit">
        <span class="mr-main"><span class="mr-name">${x.title ? `${esc(x.title)} · ` : ''}${esc(x.name)}</span><div class="mr-sub">${esc(x.employeeNumber)}</div></span>
        <span class="hbar" style="width:84px;flex:none"><div style="width:${(x.days / maxAbs) * 100}%;background:var(--absent)"></div></span>
        <span class="mr-val" style="color:var(--absent)">${num(x.days)}</span></a>`).join('')}</div>` : `<p class="muted">${esc(t('dashNoAbsence'))}</p>`}</section>`;

    return `
    <div class="dash-grid">${trendCard}${mixCard}</div>
    <div class="dash-grid">${absTrendCard}${deptCard}</div>
    <div class="dash-grid">${leaveTypesCard}${topCard}</div>`;
  };

  m.innerHTML = head(t('dashboard'), `${S.settings.company_name ?? ''} · ${fmtDate(d.today)}`) + setup + hero + band + (ins ? charts() : fallback());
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
    f.q ? chipFor('q', t('pageSearch'), f.q) : '',
    f.status !== 'all' ? chipFor('status', t('status'), statusText(f.status)) : '',
    f.departmentId ? chipFor('departmentId', t('department'), optName(S.meta.departments, f.departmentId)) : '',
    f.maritalStatus ? chipFor('maritalStatus', t('maritalStatus'), t(f.maritalStatus === 'Married' ? 'married' : 'single')) : '',
    f.reportsToId ? chipFor('reportsToId', t('reportsTo'), empOpt(S.meta.employees.find((x) => String(x.id) === f.reportsToId) ?? {})) : '',
    f.joiningFrom ? chipFor('joiningFrom', t('joiningFrom'), fmtDate(f.joiningFrom)) : '',
    f.joiningTo ? chipFor('joiningTo', t('joiningTo'), fmtDate(f.joiningTo)) : '',
  ].filter(Boolean);
  const tools = `<div class="card emp-tools">
    <div class="filters" style="margin:0">
      ${field(t('pageSearch'), `<input type="search" id="fq" value="${esc(f.q)}" placeholder="${esc(t('searchPeople'))}" aria-label="${esc(t('searchPeople'))}">`)}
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
    (data.rows.length ? `<div class="table-wrap freeze-1 scroll-lg" data-api="/employees" data-tt-nosearch data-tt-noexport><table class="emp-table"><thead><tr><th data-lock>${esc(t('employeeId'))}</th><th>${esc(t('title'))}</th><th data-lock>${esc(t('name'))}</th><th>${esc(t('department'))}</th><th>${esc(t('status'))}</th><th>${esc(t('maritalStatus'))}</th><th>${esc(t('joiningDate'))}</th><th>${esc(t('contactInfo'))}</th></tr></thead><tbody>${rows}</tbody></table></div>`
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
       <label class="check"><input type="checkbox" id="imp-opt-update"> ${esc(t('updateExistingEmployees'))}</label>
       ${field(t('importDateFormat'), `<select id="imp-opt-dates"><option value="DMY">${esc(t('dateDMY'))}</option><option value="MDY">${esc(t('dateMDY'))}</option></select>`)}`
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
            dateFormat: $('#imp-opt-dates', ov)?.value || 'DMY',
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
          ${shown.map((r) => { const [cls, lk] = stChip[r.status]; const detail = [...(r.errors ?? []), ...(r.warnings ?? [])].join('; '); return `<tr><td class="num">${r.row}</td><td>${esc([r.employeeNumber, r.label].filter(Boolean).join(' · ') || r.label)}${r.joiningDate ? ` <span class="muted small">· ${esc(r.joiningDate)}</span>` : ''}</td><td><span class="chip ${cls}">${esc(t(lk))}</span></td><td class="small">${esc(detail)}</td></tr>`; }).join('')}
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
  const lsData = tab === 'leaveSettings' ? await get(`/employees/${id}/leave-settings`).catch(() => null) : null;

  const dept = S.meta.departments.find((d) => d.id === e.department_id);
  const tabs = ['overview', 'attendance', 'leave', 'dayOffs', 'leaveSettings', 'ledger', 'activity'];
  const labels = { overview: t('overview'), attendance: t('attendanceTab'), leave: t('leaveBalances'), dayOffs: t('dayOffsTab'), leaveSettings: t('leaveSettingsTab'), ledger: t('ledger'), activity: t('activityTab') };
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
  const moName = (i) => t('monthNames').split(',')[Number(i) - 1] ?? '';
  const lsRowToDraft = (p) => ({
    kind: p.kind, month: p.month, startDay: p.start_day ?? p.startDay, nth: p.nth, weekday: p.weekday,
    intervalMonths: p.interval_months ?? p.intervalMonths, anchorDate: p.anchor_date ?? p.anchorDate,
    durationDays: Number(p.duration_days ?? p.durationDays ?? 1),
    validFrom: p.valid_from ?? p.validFrom, validUntil: p.valid_until ?? p.validUntil,
  });
  const lsMatches = (dr, dStr) => {
    if (dr.validFrom && dStr < dr.validFrom) return false;
    if (dr.validUntil && dStr > dr.validUntil) return false;
    const y = Number(dStr.slice(0, 4));
    const mo = Number(dStr.slice(5, 7));
    const dim = new Date(Date.UTC(y, mo, 0)).getUTCDate();
    const diffDays = (a, b) => Math.round((Date.parse(a) - Date.parse(b)) / 864e5);
    const inRangeFrom = (start) => { const diff = diffDays(dStr, start); return diff >= 0 && diff < dr.durationDays; };
    if (dr.kind === 'yearly_range') {
      for (const yy of [y - 1, y]) {
        const dd = Math.min(Number(dr.startDay), new Date(Date.UTC(yy, dr.month, 0)).getUTCDate());
        if (inRangeFrom(`${yy}-${String(dr.month).padStart(2, '0')}-${String(dd).padStart(2, '0')}`)) return true;
      }
      return false;
    }
    if (dr.kind === 'nth_yearly') {
      if (mo !== dr.month) return false;
      const wd = new Date(dStr + 'T00:00:00Z').getUTCDay();
      if (wd !== dr.weekday) return false;
      if (dr.nth === -1) return new Date(Date.parse(dStr) + 7 * 864e5).getUTCMonth() !== new Date(Date.parse(dStr)).getUTCMonth();
      return Math.ceil(Number(dStr.slice(8, 10)) / 7) === dr.nth;
    }
    if (!dr.anchorDate) return false;
    const anchorIdx = Number(dr.anchorDate.slice(0, 4)) * 12 + Number(dr.anchorDate.slice(5, 7)) - 1;
    const curIdx = y * 12 + mo - 1;
    for (const idx of [curIdx - 1, curIdx]) {
      if (idx < anchorIdx || (idx - anchorIdx) % Number(dr.intervalMonths) !== 0) continue;
      const yy = Math.floor(idx / 12);
      const mm = (idx % 12) + 1;
      const dd = Math.min(Number(dr.anchorDate.slice(8, 10)), new Date(Date.UTC(yy, mm, 0)).getUTCDate());
      if (inRangeFrom(`${yy}-${String(mm).padStart(2, '0')}-${String(dd).padStart(2, '0')}`)) return true;
    }
    return false;
  };
  const patTextLs = (p0) => {
    const p = lsRowToDraft(p0);
    const len = `${num(p.durationDays)} ${t('days')}`;
    if (p.kind === 'yearly_range') return `${t('leaveKindYearly')} · ${moName(p.month)} ${p.startDay} · ${len}`;
    if (p.kind === 'nth_yearly') return `${t('leaveKindNth')} · ${t(nthKey(p.nth))} ${wkName(p.weekday)} ${t('patternMonth').toLowerCase()} ${moName(p.month)} · ${len}`;
    return `${t('leaveKindEveryN')} · ${t('everyNMonthsLbl')}: ${p.intervalMonths} · ${t('firstOccurrence')} ${fmtDate(p.anchorDate)} · ${len}`;
  };
  const nextPlannedLs = (p) => {
    const dr = lsRowToDraft(p);
    const t0 = new Date(S.meta.today + 'T00:00:00Z').getTime();
    for (let i = 0; i < 370; i++) {
      const d = new Date(t0 + i * 864e5).toISOString().slice(0, 10);
      if (lsMatches(dr, d)) return fmtDate(d);
    }
    return '—';
  };
  function buildLeaveSettingsHtml() {
    const d = lsData ?? { entitlements: [], breakdown: [], patterns: [], credits: [], types: [], previewDates: [], previewConflicts: [], suggestions: [], year: new Date().getFullYear() };
    const types = d.types ?? [];
    const typeOpts = (sel) => opts(types, 'id', (r2) => pick(r2.name_en, r2.name_ar), String(sel ?? ''), t('selectLeaveType'));
    const monthOpts = (sel) => opts([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map((v2) => ({ v: String(v2), l: moName(v2) })), 'v', (r2) => r2.l, String(sel));
    const wdOptsLs = (sel) => opts([0, 1, 2, 3, 4, 5, 6].map((v2) => ({ v: v2, l: wkName(v2) })), 'v', (r2) => r2.l, String(sel));
    const sumById = new Map((d.breakdown ?? []).map((b) => [b.id, b]));
    const sugHtml = (d.suggestions ?? []).length ? `<div class="notice" style="margin-bottom:12px"><strong>${esc(t('smartSuggestion'))}</strong>${d.suggestions.map((sg, i) => {
      const txt = sg.kind === 'yearly_range'
        ? t('suggestionYearly').replace('{count}', String(sg.count ?? '')).replace('{month}', moName(sg.month)).replace('{day}', String(sg.startDay)).replace('{years}', String(sg.years ?? ''))
        : t('suggestionInterval').replace('{n}', String(sg.intervalMonths)).replace('{count}', String(sg.count ?? ''));
      return `<div class="row" style="justify-content:space-between;margin-top:6px"><span>${esc(txt)} <span class="chip st-warn">${esc(sg.confidence === 'high' ? t('confidenceLabel') : '')}</span></span><button type="button" class="btn sm primary" data-ls-suggest="${i}">${esc(t('applyPlannedSuggestion'))}</button></div>`;
    }).join('')}</div>` : '';
    const entLabelLs = (x) => `${num(x.days_per_year)} ${t('daysPerYear')} · ${x.accrual_mode === 'monthly' ? t('accrualMonthly') : t('accrualUpfront')}${Number(x.carryover_days) > 0 ? ` · ${t('carryoverCap')}: ${num(x.carryover_days)}` : ''}`;
    const entHtml = (d.entitlements ?? []).length ? d.entitlements.map((x, i) => {
      const sum = sumById.get(x.id);
      return `<div class="do-rule"><div><strong>${esc(pick(x.leave_type_name_en, x.leave_type_name_ar))}</strong> <span class="muted small">· ${esc(entLabelLs(x))}</span><div class="muted small">${esc(t('creditedForYear').replace('{year}', String(d.year ?? '')))}: ${num(sum?.amount ?? 0)} ${esc(t('days'))}${sum?.coveredFrom ? ` · ${esc(fmtDate(sum.coveredFrom))} → ${esc(fmtDate(sum.coveredTo))}` : ''}${x.note ? ` · ${esc(x.note)}` : ''}</div></div><div class="row"><button type="button" class="btn sm" data-ls-ent-edit="${i}">${esc(t('edit'))}</button> <button type="button" class="btn sm danger" data-ls-ent-del="${i}">${esc(t('delete'))}</button></div></div>`;
    }).join('') : `<p class="muted">${esc(t('noEntitlements'))}</p>`;
    const patHtml = (d.patterns ?? []).length ? d.patterns.map((p, i) => `<div class="do-rule"><div><strong><span class="swatch" style="background:${esc(p.leave_type_color ?? '#2563eb')}"></span>${esc(patTextLs(p))}</strong> <span class="muted small">· ${esc(pick(p.leave_type_name_en, p.leave_type_name_ar))}${p.note ? ` · ${esc(p.note)}` : ''}</span><div class="muted small">${validityText(p) ? `${esc(validityText(p))} · ` : ''}${esc(t('nextPlannedLeave'))}: ${esc(nextPlannedLs(p))}</div></div><div class="row"><button type="button" class="btn sm" data-ls-pat-edit="${i}">${esc(t('edit'))}</button> <button type="button" class="btn sm danger" data-ls-pat-del="${i}">${esc(t('delete'))}</button></div></div>`).join('') : `<p class="muted">${esc(t('noPlannedPatterns'))}</p>`;
    const srcKey = { on_leave: 'compSourceOnLeave', on_planned: 'compSourceOnPlanned', on_dayoff: 'compSourceOnDayoff' };
    const creditsHtml = (d.credits ?? []).length ? d.credits.map((c, i) => {
      const remaining = Number(c.remaining_days ?? c.days);
      const used = remaining <= 0;
      return `<div class="do-rule"><div><strong>${num(remaining)} ${esc(t('days'))}</strong>${remaining > 0 && Number(c.used_days ?? 0) > 0 ? ` <span class="muted small">· ${esc(t('compPartiallyUsed'))} (${num(c.used_days)} / ${num(c.days)})</span>` : ''} <span class="muted small">· ${esc(t(srcKey[c.source] ?? 'compSourceOnLeave'))}${c.leave_type_name_en ? ` · ${esc(pick(c.leave_type_name_en, c.leave_type_name_ar))}` : ''}</span><div class="muted small">${esc(t('compEarnedOn'))} ${esc(fmtDate(c.earned_date))}${used ? ` · ${esc(t('compCreditBadge'))}: #${c.used_application_id}` : ''}${c.note ? ` · ${esc(c.note)}` : ''}</div></div><div class="row">${used ? `<span class="chip st-neutral">${esc(t('compCreditBadge'))} · #${c.used_application_id}</span>` : `<a class="btn sm primary" href="#/leave/new?employeeId=${id}&compCreditId=${c.id}">${esc(t('compRequestLeave'))}</a> <button type="button" class="btn sm danger" data-ls-credit-del="${i}">${esc(t('delete'))}</button>`}</div></div>`;
    }).join('') : `<p class="muted">${esc(t('noCompCredits'))}</p>`;
    const upcoming = (d.previewDates ?? []).filter((x) => x.date >= S.meta.today).slice(0, 14);
    const previewHtml = `<h3 style="margin:18px 0 6px">${esc(t('nextPlannedLeave'))}</h3>${upcoming.length ? `<div class="row">${upcoming.map((x) => `<span class="chip st-ok" title="${esc(pick(x.leaveTypeNameEn, x.leaveTypeNameAr))}">${esc(fmtDate(x.date))}</span>`).join('')}</div>` : `<p class="muted small">${esc(t('noData'))}</p>`}${(d.previewConflicts ?? []).length ? `<p class="small" style="margin-top:8px">${esc(t('plannedConflicts'))} ${d.previewConflicts.map((x) => esc(fmtDate(x))).join(', ')}</p>` : ''}`;
    return `<section class="card"><h2>${esc(t('leaveSettingsTab'))}</h2>
      ${sugHtml}
      <h3 style="margin:6px 0 4px">${esc(t('entitlementsTitle'))}</h3>
      ${entHtml}
      <h4 id="ls-ent-title" style="margin:18px 0 4px">${esc(t('addEntitlement'))}</h4>
      <div class="form-grid">
        ${field(t('leaveTypeLbl'), `<select id="ls-ent-type">${typeOpts(types[0]?.id)}</select>`, true)}
        ${field(t('daysPerYear'), `<input type="number" id="ls-ent-days" min="0" max="365" step="0.5">`, true)}
        ${field(t('accrualMode'), `<select id="ls-ent-mode">${opts([{ v: 'upfront', l: t('accrualUpfront') }, { v: 'monthly', l: t('accrualMonthly') }], 'v', (r2) => r2.l, 'upfront')}</select>`)}
        ${field(t('carryoverCap'), `<input type="number" id="ls-ent-carry" min="0" step="0.5" value="0">`)}
        ${field(t('effectiveFrom'), `<input type="date" id="ls-ent-from">`)}
        ${field(t('effectiveUntil'), `<input type="date" id="ls-ent-until">`)}
        ${field(t('note'), `<input id="ls-ent-note">`)}
      </div>
      <div class="row" style="justify-content:flex-end;margin-top:8px"><button type="button" class="btn" id="ls-ent-cancel" hidden>${esc(t('cancel'))}</button><button type="button" class="btn primary" id="ls-ent-save">${ic('check')} ${esc(t('save'))}</button></div>
      <h3 style="margin:22px 0 4px">${esc(t('plannedLeaveTitle'))}</h3>
      ${patHtml}
      <h4 id="ls-pat-title" style="margin:18px 0 4px">${esc(t('addPlannedLeave'))}</h4>
      <div class="segrow" id="ls-kind">
        <button type="button" class="btn sm segbtn" data-kind="yearly_range" aria-pressed="true">${esc(t('leaveKindYearly'))}</button>
        <button type="button" class="btn sm segbtn" data-kind="nth_yearly" aria-pressed="false">${esc(t('leaveKindNth'))}</button>
        <button type="button" class="btn sm segbtn" data-kind="every_months" aria-pressed="false">${esc(t('leaveKindEveryN'))}</button>
      </div>
      <div class="form-grid">
        ${field(t('leaveTypeLbl'), `<select id="ls-pat-type">${typeOpts(types[0]?.id)}</select>`, true)}
        ${field(t('patternLength'), `<input type="number" id="ls-pat-len" min="1" max="30" value="3">`, true)}
      </div>
      <div id="ls-yearly"><div class="form-grid">
        ${field(t('patternMonth'), `<select id="ls-y-month">${monthOpts(8)}</select>`)}
        ${field(t('startsOnDay'), `<input type="number" id="ls-y-day" min="1" max="31" value="10">`)}
      </div></div>
      <div id="ls-nth" hidden><div class="form-grid">
        ${field(t('patternMonth'), `<select id="ls-n-month">${monthOpts(8)}</select>`)}
        ${field(t('patternLabel'), `<select id="ls-n-sel">${opts([{ v: '1', l: t('nth1') }, { v: '2', l: t('nth2') }, { v: '3', l: t('nth3') }, { v: '4', l: t('nth4') }, { v: '5', l: t('nth5') }, { v: '-1', l: t('nthLast') }], 'v', (r2) => r2.l, '2')}</select>`)}
        ${field(t('weekdayLabel'), `<select id="ls-n-weekday">${wdOptsLs(5)}</select>`)}
      </div></div>
      <div id="ls-every" hidden><div class="form-grid">
        ${field(t('everyNMonthsLbl'), `<input type="number" id="ls-e-n" min="1" max="12" value="2">`)}
        ${field(t('firstOccurrence'), `<input type="date" id="ls-e-anchor" value="${esc(S.meta.today)}">`)}
      </div></div>
      <div class="form-grid" style="margin-top:8px">
        ${field(t('effectiveFrom'), `<input type="date" id="ls-pat-from" value="${esc(S.meta.today)}">`)}
        ${field(t('effectiveUntil'), `<input type="date" id="ls-pat-until">`)}
        ${field(t('note'), `<input id="ls-pat-note">`)}
      </div>
      <div id="ls-cal" class="do-cal"></div>
      <p class="small muted" id="ls-summary"></p>
      <div class="row" style="justify-content:flex-end"><button type="button" class="btn" id="ls-pat-cancel" hidden>${esc(t('cancel'))}</button><button type="button" class="btn primary" id="ls-pat-save">${ic('check')} ${esc(t('save'))}</button></div>
      ${previewHtml}
      <h3 style="margin:22px 0 4px">${esc(t('compCreditsTitle'))}</h3>
      <p class="small muted">${esc(t('compCreditsHint'))}</p>
      <div class="row" style="margin-bottom:8px"><button type="button" class="btn sm" id="ls-comp-scan">${esc(t('compScanNow'))}</button></div>
      ${creditsHtml}
    </section>`;
  }
  const leaveSettingsHtml = tab === 'leaveSettings' ? buildLeaveSettingsHtml() : '';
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
    leaveSettings: leaveSettingsHtml,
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

  const initLeaveSettings = () => {
    const d = lsData ?? { entitlements: [], patterns: [], credits: [], suggestions: [] };
    const el = (s) => $(s, m);
    // ---------- entitlements ----------
    let editingEntId = null;
    const resetEntForm = () => {
      editingEntId = null;
      el('#ls-ent-title').textContent = t('addEntitlement');
      el('#ls-ent-cancel').hidden = true;
      el('#ls-ent-days').value = '';
      el('#ls-ent-carry').value = '0';
      el('#ls-ent-from').value = '';
      el('#ls-ent-until').value = '';
      el('#ls-ent-note').value = '';
      el('#ls-ent-mode').value = 'upfront';
    };
    el('#ls-ent-cancel').onclick = () => resetEntForm();
    el('#ls-ent-save').onclick = async () => {
      try {
        const entRes = await put(`/employees/${id}/leave-settings/entitlements`, {
          leaveTypeId: Number(el('#ls-ent-type').value),
          daysPerYear: Number(el('#ls-ent-days').value),
          accrualMode: el('#ls-ent-mode').value,
          carryoverDays: Number(el('#ls-ent-carry').value || 0),
          validFrom: el('#ls-ent-from').value || null,
          validUntil: el('#ls-ent-until').value || null,
          note: el('#ls-ent-note').value.trim(),
        });
        toast(t('save') + ' ✓');
        if (entRes?.adjustments?.length) toast(`${t('entitlementAdjusted')} ${entRes.adjustments.map((a) => a.adjustment).join(', ')}`);
        refresh();
      } catch (err) { fail(err); }
    };
    $$('[data-ls-ent-edit]', m).forEach((b) => {
      b.onclick = () => {
        const x = d.entitlements[Number(b.dataset.lsEntEdit)];
        if (!x) return;
        editingEntId = x.id;
        el('#ls-ent-title').textContent = t('editEntitlement');
        el('#ls-ent-cancel').hidden = false;
        el('#ls-ent-type').value = String(x.leave_type_id);
        el('#ls-ent-days').value = x.days_per_year;
        el('#ls-ent-mode').value = x.accrual_mode;
        el('#ls-ent-carry').value = x.carryover_days;
        el('#ls-ent-from').value = x.valid_from ?? '';
        el('#ls-ent-until').value = x.valid_until ?? '';
        el('#ls-ent-note').value = x.note ?? '';
      };
    });
    $$('[data-ls-ent-del]', m).forEach((b) => {
      b.onclick = async () => {
        const x = d.entitlements[Number(b.dataset.lsEntDel)];
        if (!x) return;
        if (!(await confirmAction(`${t('delete')}: ${pick(x.leave_type_name_en, x.leave_type_name_ar)}? ${t('cannotUndo')}`))) return;
        try { await del(`/employees/${id}/leave-settings/entitlements/${x.id}`); toast(t('delete') + ' ✓'); refresh(); } catch (err) { fail(err); }
      };
    });
    // ---------- planned-leave patterns ----------
    let kind = 'yearly_range';
    let editingPatId = null;
    const companyWeekend = (() => { try { return JSON.parse(S.settings.weekly_off || '[0,6]'); } catch { return [0, 6]; } })();
    const draftPat = () => ({
      kind,
      month: Number((kind === 'yearly_range' ? el('#ls-y-month') : el('#ls-n-month'))?.value || 8),
      startDay: Number(el('#ls-y-day')?.value || 10),
      nth: Number(el('#ls-n-sel')?.value || 2),
      weekday: Number(el('#ls-n-weekday')?.value || 5),
      intervalMonths: Number(el('#ls-e-n')?.value || 2),
      anchorDate: el('#ls-e-anchor')?.value || null,
      durationDays: Number(el('#ls-pat-len')?.value || 1),
      validFrom: el('#ls-pat-from').value || null,
      validUntil: el('#ls-pat-until').value || null,
    });
    const renderCalLs = () => {
      const dr = draftPat();
      const t0 = new Date(S.meta.today + 'T00:00:00Z').getTime();
      const first = t0 - new Date(t0).getUTCDay() * 864e5;
      let cells = [0, 1, 2, 3, 4, 5, 6].map((i) => `<div class="cal-h">${esc(wkName(i))}</div>`).join('');
      for (let i = 0; i < 56; i++) {
        const dt = new Date(first + i * 864e5);
        const ds = dt.toISOString().slice(0, 10);
        const wd = dt.getUTCDay();
        const off = lsMatches(dr, ds);
        cells += `<div class="cal-c${companyWeekend.includes(wd) ? ' cal-wknd' : ''}${off ? ' cal-off' : ''}${ds === S.meta.today ? ' cal-today' : ''}${ds < S.meta.today ? ' cal-past' : ''}" title="${esc(fmtDate(ds))}">${dt.getUTCDate()}</div>`;
      }
      let count12m = 0;
      for (let i = 0; i < 365; i++) {
        const ds = new Date(t0 + i * 864e5).toISOString().slice(0, 10);
        if (lsMatches(dr, ds)) count12m++;
      }
      el('#ls-cal').innerHTML = cells;
      el('#ls-summary').textContent = `${patTextLs(dr)} · ${count12m} ${t('plannedCount12m')}`;
    };
    const setKindLs = (k) => {
      kind = k;
      $$('#ls-kind .segbtn', m).forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.kind === k)));
      el('#ls-yearly').hidden = k !== 'yearly_range';
      el('#ls-nth').hidden = k !== 'nth_yearly';
      el('#ls-every').hidden = k !== 'every_months';
      renderCalLs();
    };
    $$('#ls-kind .segbtn', m).forEach((b) => { b.onclick = () => setKindLs(b.dataset.kind); });
    ['#ls-y-month', '#ls-y-day', '#ls-n-month', '#ls-n-sel', '#ls-n-weekday', '#ls-e-n', '#ls-e-anchor', '#ls-pat-len', '#ls-pat-from', '#ls-pat-until'].forEach((sel) => {
      el(sel)?.addEventListener('change', renderCalLs);
    });
    const patPayload = (dr) => ({
      leaveTypeId: Number(el('#ls-pat-type').value),
      kind: dr.kind,
      month: dr.month, startDay: dr.startDay, nth: dr.nth, weekday: dr.weekday,
      intervalMonths: dr.intervalMonths, anchorDate: dr.anchorDate,
      durationDays: dr.durationDays,
      validFrom: dr.validFrom, validUntil: dr.validUntil,
      note: el('#ls-pat-note').value.trim(),
    });
    const resetPatForm = () => {
      editingPatId = null;
      el('#ls-pat-title').textContent = t('addPlannedLeave');
      el('#ls-pat-cancel').hidden = true;
    };
    el('#ls-pat-cancel').onclick = () => resetPatForm();
    el('#ls-pat-save').onclick = async () => {
      const payload = patPayload(draftPat());
      try {
        if (editingPatId) await put(`/employees/${id}/leave-settings/patterns/${editingPatId}`, payload);
        else await post(`/employees/${id}/leave-settings/patterns`, payload);
        toast(t('save') + ' ✓');
        refresh();
      } catch (err) { fail(err); }
    };
    $$('[data-ls-pat-edit]', m).forEach((b) => {
      b.onclick = () => {
        const p = d.patterns[Number(b.dataset.lsPatEdit)];
        if (!p) return;
        editingPatId = p.id;
        el('#ls-pat-title').textContent = t('editPlannedLeave');
        el('#ls-pat-cancel').hidden = false;
        el('#ls-pat-type').value = String(p.leave_type_id);
        el('#ls-pat-len').value = p.duration_days;
        el('#ls-pat-from').value = p.valid_from ?? S.meta.today;
        el('#ls-pat-until').value = p.valid_until ?? '';
        el('#ls-pat-note').value = p.note ?? '';
        setKindLs(p.kind);
        if (p.kind === 'yearly_range') { el('#ls-y-month').value = String(p.month); el('#ls-y-day').value = p.start_day; }
        if (p.kind === 'nth_yearly') { el('#ls-n-month').value = String(p.month); el('#ls-n-sel').value = String(p.nth); el('#ls-n-weekday').value = String(p.weekday); }
        if (p.kind === 'every_months') { el('#ls-e-n').value = p.interval_months; el('#ls-e-anchor').value = p.anchor_date ?? S.meta.today; }
        renderCalLs();
      };
    });
    $$('[data-ls-pat-del]', m).forEach((b) => {
      b.onclick = async () => {
        const p = d.patterns[Number(b.dataset.lsPatDel)];
        if (!p) return;
        if (!(await confirmAction(`${t('delete')}: ${patTextLs(p)}? ${t('cannotUndo')}`))) return;
        try { await del(`/employees/${id}/leave-settings/patterns/${p.id}`); toast(t('delete') + ' ✓'); refresh(); } catch (err) { fail(err); }
      };
    });
    $$('[data-ls-suggest]', m).forEach((b) => {
      b.onclick = async () => {
        const sg = (d.suggestions ?? [])[Number(b.dataset.lsSuggest)];
        if (!sg) return;
        try {
          await post(`/employees/${id}/leave-settings/patterns`, {
            leaveTypeId: sg.leaveTypeId ?? Number(el('#ls-pat-type').value),
            kind: sg.kind, month: sg.month, startDay: sg.startDay, nth: sg.nth, weekday: sg.weekday,
            intervalMonths: sg.intervalMonths, anchorDate: sg.anchorDate, durationDays: sg.durationDays,
            validFrom: S.meta.today,
          });
          toast(t('save') + ' ✓');
          refresh();
        } catch (err) { fail(err); }
      };
    });
    // ---------- compensatory credits ----------
    el('#ls-comp-scan').onclick = async () => {
      try {
        const r = await post(`/employees/${id}/leave-settings/comp-scan`, {});
        toast(`${t('compCreditsTitle')}: +${num(r.created?.length ?? 0)} ✓`);
        refresh();
      } catch (err) { fail(err); }
    };
    $$('[data-ls-credit-del]', m).forEach((b) => {
      b.onclick = async () => {
        const c = d.credits[Number(b.dataset.lsCreditDel)];
        if (!c) return;
        if (!(await confirmAction(`${t('delete')}: ${c.days} ${t('days')} · ${fmtDate(c.earned_date)}? ${t('cannotUndo')}`))) return;
        try { await del(`/employees/${id}/leave-settings/credits/${c.id}`); toast(t('delete') + ' ✓'); refresh(); } catch (err) { fail(err); }
      };
    });
    renderCalLs();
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
  if (tab === 'leaveSettings') initLeaveSettings();
}

export function ledgerTable(rows) {
  if (!rows.length) return empty(t('noData'));
  return `<div class="table-wrap scroll-md" data-tt-actions><table><thead><tr><th>${esc(t('posted'))}</th><th>${esc(t('title'))}</th><th>${esc(t('employee'))}</th><th>${esc(t('leaveTypeLbl'))}</th><th>${esc(t('txType'))}</th><th>${esc(t('from'))}</th><th>${esc(t('to'))}</th><th>${esc(t('days'))}</th><th>${esc(t('runningBalance'))}</th></tr></thead><tbody>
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

