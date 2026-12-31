import { S, $, $$, t, esc, num, fmtDate, pick, empLabel, empName, deptName, norm, get, post, put, del, refresh, toast, fail, modal, formValues, opts, field, empty, head, exportLink, chip, statusText, wkName, addDay, qs, ic, confirmAction, cappedNotice, sourceText, crumbLink, segbar } from './core.js';
import { catalogue, attInfo, attBadge, attOptions, attLegend } from './statuses.js';

// Codes a person can set by hand — every code, including LV (leave recorded
// directly on the attendance record without a leave request).
const manualCodes = () => catalogue().filter((s) => s.manual).map((s) => s.code);
const statusOptions = (codes, selected) => attOptions(codes, selected);
const ALL_CODES = () => catalogue().map((s) => s.code);

// ---------- attendance register ----------
const skipReasonText = (reason) => {
  const r = String(reason ?? '');
  if (r === 'Already marked') return t('skipAlreadyMarked');
  if (r === 'Weekly off') return t('skipWeeklyOff');
  if (r === 'Employee day off') return t('employeeDayOff');
  if (r.startsWith('On approved leave')) return t('skipOnLeave');
  if (r === 'Outside employment dates') return t('skipOutsideDates');
  if (r === 'Employee not found') return t('skipNotFound');
  if (r === 'Before tracking start') return t('skipBeforeTracking');
  if (r.startsWith('Status is ')) return `${t('skipStatus')}: ${statusText(r.slice(10))}`;
  return r;
};

export async function pageAttendance(m, q) {
  const f = { from: q.from ?? S.meta.today.slice(0, 8) + '01', to: q.to ?? S.meta.today, status: q.status ?? 'all', departmentId: q.departmentId ?? '', codes: q.codes ?? '', late: q.late ?? '' };
  const filtered = Boolean(q.from || q.to || q.status || q.departmentId || q.codes || q.late);
  const rows = await get('/attendance?' + qs(f));
  m.innerHTML = head(t('attendance'), crumbLink(t('attendance'), '#/attendance'), `${exportLink('attendance', f)}<a class="btn icon-btn" href="#/attendance-tool?date=${f.to}" aria-label="${esc(t('attendanceTool'))}" data-tip="${esc(t('attendanceTool'))}">${ic('square-pen')}</a><button class="btn primary icon-btn" id="mark" aria-label="${esc(t('markAttendance'))}" data-tip="${esc(t('markAttendance'))}">${ic('calendar-check')}</button>`) +
    `${rows.length === 5000 ? cappedNotice(5000) : ''}${(f.codes || f.late) ? `<div class="notice" style="margin-bottom:12px">${esc(t('status'))}: ${esc(f.codes || t('lateEntry'))}</div>` : ''}
    <div class="filters">
      ${field(t('from'), `<input type="date" id="af" value="${esc(f.from)}">`)}
      ${field(t('to'), `<input type="date" id="at" value="${esc(f.to)}">`)}
      ${field(t('status'), `<select id="as"><option value="all">${esc(t('allStatuses'))}</option>${statusOptions(ALL_CODES(), f.status)}</select>`)}
      ${field(t('department'), `<select id="ad">${opts(S.meta.departments, 'id', deptName, f.departmentId, t('allDepartments'))}</select>`)}
      <button class="btn" id="apply-f">${esc(t('filter'))}</button>
    </div>` +
    `<details class="card guide"><summary><strong>${esc(t('statusGuide'))}</strong> <span class="muted small">${esc(t('statusGuideHint'))}</span></summary>${attLegend()}</details>` +
    (rows.length ? `<div class="table-wrap scroll-lg" data-api="/attendance" data-tt-noexport><table><thead><tr><th>${esc(t('date'))}</th><th>${esc(t('employeeId'))}</th><th>${esc(t('title'))}</th><th>${esc(t('employee'))}</th><th>${esc(t('status'))}</th><th>${esc(t('leaveTypeLbl'))}</th><th>${esc(t('flags'))}</th><th>${esc(t('source'))}</th><th></th></tr></thead><tbody>
      ${rows.map((r) => `<tr data-id="${r.id}"><td class="num">${fmtDate(r.att_date)}</td><td class="num">${esc(r.employee_number)}</td><td>${r.title ? esc(r.title) : '<span class="muted">—</span>'}</td><td><a href="#/employees/${r.employee_id}">${esc(empName(r))}</a></td><td>${attBadge(r.status, { compact: true })}</td><td>${r.leave_type_en ? `<span class="swatch" style="background:${esc(r.leave_color)}"></span>${esc(r.leave_type_en)}` : ''}</td><td>${r.late_entry ? `<span class="chip st-warn">${esc(t('lateEntry'))}</span> ` : ''}${r.early_exit ? `<span class="chip st-warn">${esc(t('earlyExit'))}</span>` : ''}</td><td class="small">${esc(sourceText(r.source))}</td><td class="actions">${r.leave_application_id ? `<a href="#/leave?id=${r.leave_application_id}">#${r.leave_application_id}</a>` : `<button class="btn sm" data-edit="${r.id}">${esc(t('edit'))}</button> <button class="btn sm danger" data-del="${r.id}">${esc(t('delete'))}</button>`}</td></tr>`).join('')}
    </tbody></table></div>` : filtered
      ? empty(t('noMatchingRecords'), t('filteredEmptyHint'), `<div class="cta"><a class="btn" href="#/attendance">${esc(t('resetFilters'))}</a></div>`)
      : empty(t('noData'), '', `<button class="btn primary" id="mark2">${esc(t('markAttendance'))}</button>`));
  $('#apply-f').onclick = () => { location.hash = '#/attendance?' + qs({ from: $('#af').value, to: $('#at').value, status: $('#as').value, departmentId: $('#ad').value }); };
  $('#mark').onclick = () => markModal();
  $('#mark2')?.addEventListener('click', () => markModal());
  $$('[data-del]', m).forEach((b) => { b.onclick = async () => { const r = rows.find((x) => String(x.id) === b.dataset.del); if (!(await confirmAction(`${t('delete')} ${r ? `${r.employee_name} · ${fmtDate(r.att_date)}` : ''}? ${t('cannotUndo')}`))) return; try { await del(`/attendance/${b.dataset.del}`); toast(t('delete') + ' ✓'); refresh(); } catch (e) { fail(e); } }; });
  $$('[data-edit]', m).forEach((b) => { b.onclick = () => editAttendanceModal(b.dataset.edit, rows.find((r) => String(r.id) === b.dataset.edit)); });
}

function editAttendanceModal(id, r) {
  const html = `<form id="ea" class="form-grid">
    ${field(t('status'), `<select name="status">${statusOptions(manualCodes(), r.status)}</select>`)}
    <label class="check"><input type="checkbox" name="lateEntry" ${r.late_entry ? 'checked' : ''}> ${esc(t('lateEntry'))}</label>
    <label class="check"><input type="checkbox" name="earlyExit" ${r.early_exit ? 'checked' : ''}> ${esc(t('earlyExit'))}</label>
    ${field(t('notes'), `<input name="notes" value="${esc(r.notes ?? '')}">`)}
    <div style="grid-column:1/-1" class="row"><button class="btn" type="button" data-close>${esc(t('cancel'))}</button><button class="btn primary" type="submit">${esc(t('save'))}</button></div></form>`;
  modal(`${t('edit')}: ${r.employee_name} · ${fmtDate(r.att_date)}`, html, {
    onMount: (ov, close) => {
      $('#ea', ov).onsubmit = async (e) => {
        e.preventDefault();
        const v = formValues(e.target);
        try { await put(`/attendance/${id}`, { status: v.status, lateEntry: v.lateEntry, earlyExit: v.earlyExit, notes: v.notes }); toast(t('save') + ' ✓'); close(); refresh(); } catch (err) { fail(err); }
      };
    },
  });
}

/** Bulk marking for a date range with multi-select, shift-range selection and "select filtered". */
function markModal(mOpts = {}) {
  const startDate = mOpts.date || S.meta.today;
  const preselect = mOpts.preselect ?? [];
  const emps = S.meta.employees.filter((x) => x.status === 'Active' || x.status === 'On Notice');
  const html = `<form id="mk" class="grid" style="gap:12px">
    <div class="form-grid">
      ${field(t('from'), `<input type="date" name="from" value="${esc(startDate)}" required>`, true)}
      ${field(t('to'), `<input type="date" name="to" value="${esc(mOpts.date || (mOpts.rangeTo ?? S.meta.today))}">`)}
      ${field(t('status'), `<select name="status">${statusOptions(manualCodes(), 'P')}</select>`)}
      <label class="check"><input type="checkbox" name="lateEntry"> ${esc(t('lateEntry'))}</label>
      <label class="check"><input type="checkbox" name="earlyExit"> ${esc(t('earlyExit'))}</label>
    </div>
    <div class="row"><input type="search" id="mkq" placeholder="${esc(t('searchPeople'))}" aria-label="${esc(t('searchPeople'))}" style="max-width:280px">
      <select id="mkd" aria-label="${esc(t('department'))}" style="max-width:220px">${opts(S.meta.departments, 'id', deptName, '', t('allDepartments'))}</select>
      <button class="btn" type="button" id="mkdept">${esc(t('selectFiltered'))}</button>
      <span class="sel-counter" id="mkcount">0</span></div>
    <div class="table-wrap" style="max-height:300px"><table><tbody id="mklist">${emps.map((x) => `<tr data-name="${esc(norm(`${x.title ?? ''} ${x.first_name} ${x.last_name} ${x.employee_number} ${x.full_name_ar ?? ''}`))}" data-dept="${x.department_id ?? ''}"><td style="width:36px"><input type="checkbox" value="${x.id}" ${preselect.includes(x.id) ? 'checked' : ''} aria-label="${esc(empLabel(x))}"></td><td>${x.title ? esc(x.title) : '<span class="muted">—</span>'}</td><td>${esc(empName(x))}</td><td class="num">${esc(x.employee_number)}</td></tr>`).join('')}</tbody></table></div>
    <div class="small muted">${esc(t('shiftHint'))}</div>
    <div id="mkplan" hidden></div>
    <div class="row" style="justify-content:flex-end"><button class="btn" type="button" data-close>${esc(t('cancel'))}</button><button class="btn primary" type="submit">${esc(t('markAttendance'))}</button></div>
  </form>`;
  modal(t('markAttendance'), html, {
    wide: true,
    onMount: (ov, close) => {
      const boxes = () => $$('#mklist input[type=checkbox]', ov);
      const visible = () => boxes().filter((b) => !b.closest('tr').hidden);
      const count = () => { $('#mkcount', ov).textContent = `${boxes().filter((b) => b.checked).length} ✓`; };
      let last = null;
      $('#mklist', ov).addEventListener('click', (e) => {
        const cb = e.target.closest('input[type=checkbox]');
        if (!cb) return;
        const list = visible();
        const idx = list.indexOf(cb);
        if (e.shiftKey && last !== null) {
          const [a, b] = [Math.min(last, idx), Math.max(last, idx)];
          list.slice(a, b + 1).forEach((x) => { x.checked = cb.checked; });
        }
        last = idx;
        count();
      });
      $('#mkq', ov).oninput = (e) => {
        const q = norm(e.target.value);
        $$('#mklist tr', ov).forEach((tr) => { tr.hidden = !!q && !tr.dataset.name.includes(q); });
      };
      $('#mkdept', ov).onclick = () => {
        const dep = $('#mkd', ov).value;
        visible().forEach((cb) => { if (!dep || cb.closest('tr').dataset.dept === dep) cb.checked = true; });
        count();
      };
      $('#mk', ov).onsubmit = async (e) => {
        e.preventDefault();
        const ids = boxes().filter((b) => b.checked).map((b) => Number(b.value));
        if (!ids.length) return toast(t('nothingSelected'), 'err');
        const v = formValues(e.target);
        const from = v.from;
        const to = v.to || v.from;
        const payload = { from, to, employeeIds: ids, status: v.status || 'P', lateEntry: !!v.lateEntry, earlyExit: !!v.earlyExit };
        try {
          if (to > from) {
            const plan = await post('/attendance/range-preview', payload);
            const panel = $('#mkplan', ov);
            const who2 = (x) => empLabel(S.meta.employees.find((e) => e.id === x.employeeId) ?? x);
            const skipList = plan.skipped.slice(0, 100).map((x) => `<li>${esc(who2(x))} — ${esc(skipReasonText(x.reason))} (${fmtDate(x.date)})</li>`).join('');
            panel.innerHTML = `<div class="notice">
              <strong>${esc(t('rangePlanned'))}: ${plan.planned.length}</strong> · <strong>${esc(t('rangeSkipped'))}: ${plan.skipped.length}</strong>
              <div style="margin:6px 0">${esc(t('rangeAllOrNothing'))}</div>
              ${plan.skipped.length ? `<ul style="margin:6px 0;padding-inline-start:18px;max-height:200px;overflow:auto">${skipList}${plan.skipped.length > 100 ? '<li>…</li>' : ''}</ul>` : ''}
              <div class="row" style="justify-content:flex-end"><button class="btn" type="button" data-close>${esc(t('cancel'))}</button><button class="btn primary" type="button" id="mkcommit">${esc(t('markAttendance'))}</button></div>
            </div>`;
            panel.hidden = false;
            panel.scrollIntoView({ block: 'nearest' });
            $('#mkcommit', ov).onclick = async () => {
              try {
                const r = await post('/attendance/range', payload);
                toast(`${t('marked')}: ${r.created.length}`);
                if (r.skipped.length) toast(`${t('rangeSkipped')}: ${r.skipped.length}`, 'err');
                close();
                refresh();
              } catch (err) { fail(err); }
            };
            return;
          }
          const r = await post('/attendance/bulk', { date: from, employeeIds: ids, status: payload.status, lateEntry: payload.lateEntry, earlyExit: payload.earlyExit });
          toast(`${t('marked')}: ${r.created.length}`);
          const who3 = (x) => empLabel(S.meta.employees.find((e) => e.id === x.employeeId) ?? x);
          if (r.skipped.length) toast(r.skipped.map((x) => `${who3(x)}: ${skipReasonText(x.reason)}`).join(' · '), 'err');
          close();
          refresh();
        } catch (err) { fail(err); }
      };
      count();
    },
  });
}

// ---------- attendance tool ----------
export async function pageTool(m, q) {
  const f = { date: q.date ?? S.meta.today, departmentId: q.departmentId ?? '', q: q.q ?? '' };
  const data = await get('/attendance-tool?' + qs(f));
  const groups = [
    { key: 'none', title: t('sectionNoAtt'), rows: data.noAttendance, cls: 'st-warn', options: manualCodes() },
  ];
  const section = (g) => `
    <section class="card" style="margin-bottom:14px" aria-labelledby="sec-${g.key}">
      <div class="row" style="justify-content:space-between"><h2 id="sec-${g.key}">${esc(g.title)} <span class="chip ${g.cls}">${g.rows.length}</span></h2>
      <div class="row"><button class="btn sm icon-only" data-all="${g.key}" aria-label="${esc(t('selectAll'))}" data-tip="${esc(t('selectAll'))}">${ic('check')}</button></div></div>
      ${g.rows.length ? `<div class="table-wrap" style="max-height:260px;border:none"><table><tbody>${g.rows.map((r, i) => `<tr><td style="width:36px"><input type="checkbox" data-sec="${g.key}" data-idx="${i}" value="${r.id}" aria-label="${esc(empLabel(r))}"></td><td>${r.title ? esc(r.title) : '<span class="muted">—</span>'}</td><td>${esc(r.name)}</td><td class="num">${esc(r.employee_number)}</td><td class="muted small">${esc(r.department)}</td></tr>`).join('')}</tbody></table></div>` : `<div class="muted small">${esc(t('nothingFound'))}</div>`}
    </section>`;
  m.innerHTML = head(t('attendanceTool'), crumbLink(t('attendance'), '#/attendance'), exportLink('attendance', { from: data.date, to: data.date })) +
    `<div class="filters">
      ${field(t('date'), `<input type="date" id="td" value="${esc(data.date)}">`)}
      ${field(t('department'), `<select id="tdep">${opts(S.meta.departments, 'id', deptName, f.departmentId, t('allDepartments'))}</select>`)}
      ${field(t('pageSearch'), `<input type="search" id="tq" value="${esc(f.q)}" placeholder="${esc(t('searchPeople'))}">`)}
      <button class="btn" id="tf">${esc(t('filter'))}</button>
    </div>
    ${groups.map(section).join('')}
    <div class="sticky-bar" id="tbar">
      <label class="field" style="min-width:160px"><span>${esc(t('chooseStatus'))}</span><select id="tstat"></select></label>
      <label class="check" id="tlatewrap"><input type="checkbox" id="tlate"> ${esc(t('lateEntry'))}</label>
      <label class="check" id="tearlywrap"><input type="checkbox" id="tearly"> ${esc(t('earlyExit'))}</label>
      <button class="btn primary" id="tmark">${esc(t('markAttendance'))}</button>
      <span class="muted small" id="tmsg"></span>
    </div>
    <details class="card" style="margin-top:14px"><summary><strong>${esc(t('sectionMarked'))}</strong> <span class="chip st-neutral">${data.marked.length}</span></summary>
      ${data.marked.length ? `<div class="table-wrap" style="border:none;margin-top:10px"><table><tbody>${data.marked.map((r) => `<tr><td>${r.title ? esc(r.title) : '<span class="muted">—</span>'}</td><td>${esc(r.name)}</td><td class="num">${esc(r.employee_number)}</td><td>${attBadge(r.status, { compact: true })}</td><td><a class="btn sm icon-only" href="#/attendance?from=${data.date}&to=${data.date}" aria-label="${esc(t('edit'))}" data-tip="${esc(t('edit'))}" data-tip-pos="top">${ic('pencil')}</a></td></tr>`).join('')}</tbody></table></div>` : `<div class="muted small" style="margin-top:8px">${esc(t('nothingFound'))}</div>`}
    </details>
    <details class="card" style="margin-top:14px"><summary><strong>${esc(t('sectionSkipped'))}</strong> <span class="chip st-neutral">${data.skipped.length}</span></summary>
      ${data.skipped.length ? `<div class="table-wrap" style="border:none;margin-top:10px"><table><tbody>${data.skipped.map((r) => `<tr><td>${r.title ? esc(r.title) : '<span class="muted">—</span>'}</td><td>${esc(r.name)}</td><td class="muted small">${esc(t('skippedWhy'))}: ${esc(skipReasonText(r.reason))}</td></tr>`).join('')}</tbody></table></div>` : `<div class="muted small" style="margin-top:8px">${esc(t('nothingFound'))}</div>`}
    </details>`;

  const selectedGroups = () => [...new Set($$('input[data-sec]:checked', m).map((b) => b.dataset.sec))];
  const refreshBar = () => {
    const secs = selectedGroups();
    const current = secs.length === 1 ? secs[0] : 'none';
    const g = groups.find((x) => x.key === current);
    const s = $('#tstat', m);
    const prev = s.value;
    s.innerHTML = statusOptions(g.options, g.options.includes(prev) ? prev : 'P');
    const n = $$('input[data-sec]:checked', m).length;
    $('#tmsg', m).textContent = n ? `${n} → ${statusText(s.value)}${secs.length > 1 ? ' · ' + t('oneGroupAtATime') : ''}` : '';
  };
  let last = {};
  $$('input[data-sec]', m).forEach((cb) => cb.addEventListener('click', (e) => {
    const sec = cb.dataset.sec;
    const idx = Number(cb.dataset.idx);
    if (e.shiftKey && last[sec] != null) {
      const [a, b] = [Math.min(last[sec], idx), Math.max(last[sec], idx)];
      $$(`input[data-sec="${sec}"]`, m).forEach((x) => { const i = Number(x.dataset.idx); if (i >= a && i <= b) x.checked = cb.checked; });
    }
    last[sec] = idx;
    refreshBar();
  }));
  $$('[data-all]', m).forEach((b) => { b.onclick = () => { $$(`input[data-sec="${b.dataset.all}"]`, m).forEach((x) => { x.checked = true; }); refreshBar(); }; });
  $('#tstat', m).addEventListener('change', refreshBar);
  $('#tf', m).onclick = () => { location.hash = '#/attendance-tool?' + qs({ date: $('#td', m).value, departmentId: $('#tdep', m).value, q: $('#tq', m).value.trim() }); };
  $('#tmark', m).onclick = async () => {
    const picked = $$('input[data-sec]:checked', m);
    if (!picked.length) return toast(t('nothingSelected'), 'err');
    const secs = selectedGroups();
    if (secs.length !== 1) return toast(t('oneGroupAtATime'), 'err');
    try {
      const r = await post('/attendance-tool/mark', {
        date: data.date,
        employeeIds: picked.map((b) => Number(b.value)),
        status: $('#tstat', m).value,
        lateEntry: $('#tlate', m).checked,
        earlyExit: $('#tearly', m).checked,
      });
      const parts = [`${t('marked')}: ${r.created.length + r.updated.length}`];
      if (r.skipped.length) parts.push(`${t('sectionSkipped')}: ${r.skipped.map((s) => `${s.name ?? s.employeeId} (${s.reason})`).join(', ')}`);
      toast(parts.join(' · '));
      refresh();
    } catch (e) { fail(e); }
  };
  refreshBar();
}

// ---------- monthly sheet ----------
export async function pageMonthly(m, q) {
  const f = { month: q.month ?? S.meta.today.slice(0, 7), departmentId: q.departmentId ?? '', status: q.status ?? '' };
  const sheet = await get('/reports/monthly?' + qs(f));
  // Each cell takes its colour from the status catalogue; WO and '-' keep neutral styles, future days stay blank.
  const cellStyle = (c) => { if (!c) return ''; const i = attInfo(c); return i ? ` cell-att" style="--c:${esc(i.color)}` : (c === '-' ? ' code-dash' : ' code-WO'); };
  const tot = sheet.totals;
  const mixParts = catalogue().map((x) => ({ code: x.code, label: S.lang === 'ar' ? x.ar : x.en, value: tot[x.code] ?? 0, color: x.color })).filter((x) => x.value > 0);
  const strip = sheet.rows.length ? `<div class="card sheet-strip"><h2 style="margin:0">${esc(t('monthMix'))}</h2>${segbar(mixParts, t('monthMix'))}<div class="ss-legend">${mixParts.map((x) => `<span class="tot" style="--c:${esc(x.color)}"><b>${esc(x.code)}</b> ${num(x.value)}</span>`).join('')}${tot.WO ? `<span class="tot" style="--c:var(--muted)"><b>WO</b> ${num(tot.WO)}</span>` : ''}</div></div>` : '';
  m.innerHTML = head(t('monthlySheet'), crumbLink(t('reports'), '#/reports'), `${exportLink('monthly', f, `${t('monthlySheet')} — ${f.month}`)}`) +
    `<div class="filters">
      ${field(t('monthLbl'), `<input type="month" id="mm" value="${esc(f.month)}">`)}
      ${field(t('department'), `<select id="md">${opts(S.meta.departments, 'id', deptName, f.departmentId, t('allDepartments'))}</select>`)}
      ${field(t('empStatus'), `<select id="mstatus"><option value="" ${f.status === '' ? 'selected' : ''}>${esc(t('employedInMonth'))}</option><option value="all" ${f.status === 'all' ? 'selected' : ''}>${esc(t('allStatuses'))}</option>${['Active', 'On Notice', 'Inactive', 'Suspended', 'Left'].map((s) => `<option value="${esc(s)}" ${f.status === s ? 'selected' : ''}>${esc(statusText(s))}</option>`).join('')}</select>`)}
      <button class="btn" id="mf">${esc(t('filter'))}</button>
    </div>
    ${strip}
    <div class="legend sheet-legend" style="margin-bottom:10px">
      ${catalogue().map((x) => `<span title="${esc(x.hint)}"><i style="background:${esc(x.color)}"></i><b>${esc(x.code)}</b> ${esc(x.en)} · <span lang="ar">${esc(x.ar)}</span></span>`).join('')}
      <span><i style="background:var(--surface-2)"></i>WO</span><span>- ${esc(t('unmarkedLegend'))}</span>
    </div>
    ${sheet.rows.length ? `<div class="table-wrap sheet scroll-lg"><table><thead><tr><th class="sticky-col-title">${esc(t('title'))}</th><th class="sticky-col-name">${esc(t('employee'))}</th>${sheet.days.map((d) => `<th class="num c">${d.date.slice(8)}<div class="small">${esc(wkName(d.weekday).slice(0, 2))}</div></th>`).join('')}</tr></thead><tbody>
      ${sheet.rows.map((r) => `<tr><td class="sticky-col-title">${r.title ? esc(r.title) : '<span class="muted">—</span>'}</td><td class="sticky-col-name" style="white-space:nowrap"><a href="#/employees/${r.id}">${esc(r.name)}</a> <span class="muted small">${esc(r.employee_number)}</span></td>${r.cells.map((c) => `<td class="c${cellStyle(c.code)}" title="${esc(c.date)}">${c.attendanceId ? `<a href="#/attendance?from=${c.date}&to=${c.date}" style="color:inherit">${esc(c.code)}</a>` : esc(c.code)}</td>`).join('')}</tr>`).join('')}
    </tbody><tfoot><tr><td class="sticky-col-title"></td><td class="sticky-col-name"><strong>${esc(t('totals'))}</strong></td><td colspan="${sheet.days.length}" class="small totals">${catalogue().map((x) => `<span class="tot" style="--c:${esc(x.color)}"><b>${esc(x.code)}</b> ${tot[x.code] ?? 0}</span>`).join('')} · WO ${tot.WO} · ${esc(t('lateEntry'))}: ${tot.late ?? 0} · ${esc(t('earlyExit'))}: ${tot.early}</td></tr></tfoot></table></div>` : empty(t('noEmployees'))}`;
  $('#mf').onclick = () => { location.hash = '#/reports/monthly?' + qs({ month: $('#mm').value, departmentId: $('#md').value, status: $('#mstatus').value }); };
}

// ---------- daily attendance tracking ----------
export async function pageDailyAttendance(m, q) {
  const date = q.date ?? S.meta.today;
  const d = await get('/attendance/daily?' + qs({ date }));
  const stateChip = (r) => r.code ? chip(r.code)
    : r.state === 'before' ? `<span class="chip st-neutral">${esc(t('beforeTrackingStart'))}</span>`
    : r.state === 'off' ? `<span class="chip st-neutral">${esc(t('dayOff'))}</span>`
    : `<span class="chip st-err">${esc(t('missingRecord'))}</span>`;
  const kpi = (label, v, cls = '') => `<div class="card kpi"><div class="label">${esc(label)}</div><div class="value ${cls}">${num(v)}</div></div>`;
  m.innerHTML = head(t('dailyAttendance'), crumbLink(t('attendance'), '#/attendance'),
    `<button class="btn danger icon-btn" id="send-alerts" ${d.summary.missing ? '' : 'disabled'} aria-label="${esc(t('sendMissingAlerts'))}" data-tip="${esc(t('sendMissingAlerts'))}">${ic('send')}</button>`) +
    `<form id="daily-f" class="filters">${field(t('date'), `<input type="date" name="date" value="${esc(date)}">`)}<button class="btn primary" type="submit">${esc(t('view'))}</button></form>
    <div class="grid cards" style="margin-bottom:14px">${kpi(t('activeEmployees'), d.summary.active)}${kpi(t('recordedCount'), d.summary.recorded)}${kpi(t('presentToday'), d.summary.present)}${kpi(t('missingRecords'), d.summary.missing, d.summary.missing ? 'st-absent' : '')}</div>
    ${d.weeklyOff ? `<div class="notice" style="margin-bottom:12px">${esc(t('weeklyOffNote'))}</div>` : ''}
    <div class="table-wrap"><table><thead><tr><th>${esc(t('employeeId'))}</th><th>${esc(t('title'))}</th><th>${esc(t('name'))}</th><th>${esc(t('department'))}</th><th>${esc(t('status'))}</th><th class="num">${esc(t('presentThisMonth'))}</th><th>${esc(t('actions'))}</th></tr></thead><tbody>
    ${d.rows.map((r) => `<tr><td class="num"><a href="#/employees/${r.employeeId}">${esc(r.employeeNumber)}</a></td><td>${r.title ? esc(r.title) : '<span class="muted">—</span>'}</td><td><a href="#/employees/${r.employeeId}">${esc(empName(r))}</a></td><td>${esc(pick(r.departmentEn, r.departmentAr))}</td><td>${stateChip(r)}${r.state === 'recorded' || r.status === 'Active' ? '' : ` <span class="muted small">${esc(statusText(r.status))}</span>`}</td><td class="num">${num(r.presentThisMonth)}</td><td class="actions">${r.leaveApplicationId || r.state === 'off' || r.state === 'before' ? '' : r.attendanceId ? `<button class="btn sm icon-only" data-daily-edit="${r.attendanceId}" aria-label="${esc(t('edit'))}" data-tip="${esc(t('edit'))}" data-tip-pos="top">${ic('pencil')}</button>` : r.state === 'missing' ? `<button class="btn sm icon-only" data-daily-mark="${r.employeeId}" aria-label="${esc(t('markAttendance'))}" data-tip="${esc(t('markAttendance'))}" data-tip-pos="top">${ic('pencil')}</button>` : ''}</td></tr>`).join('') || `<tr><td colspan="7">${esc(t('noData'))}</td></tr>`}
    </tbody></table></div>
    <section class="card" style="margin-top:14px"><h2>${esc(t('noLeaveThisYear'))}</h2>${d.noLeaveThisYear.length ? `<div class="row">${d.noLeaveThisYear.map((r) => `<a class="chip st-warn" href="#/employees/${r.employeeId}">${esc(empLabel(r))}</a>`).join('')}</div>` : `<div class="muted">${esc(t('noData'))}</div>`}</section>`;
  $('#daily-f').onsubmit = (e) => { e.preventDefault(); location.hash = '#/attendance/daily?' + qs({ date: formValues(e.target).date }); };
  $$('[data-daily-edit]', m).forEach((b) => { b.onclick = () => { const r = d.rows.find((x) => String(x.attendanceId) === b.dataset.dailyEdit); if (r) editAttendanceModal(r.attendanceId, { employee_name: r.name, att_date: date, status: r.code, late_entry: r.lateEntry, early_exit: r.earlyExit, notes: r.note }); }; });
  $$('[data-daily-mark]', m).forEach((b) => { b.onclick = () => markModal({ date, preselect: [Number(b.dataset.dailyMark)] }); });
  const btn = $('#send-alerts');
  if (btn) btn.onclick = async () => {
    if (!(await confirmAction(`${t('confirmSendAlerts')} (${num(d.summary.missing)})`))) return;
    try {
      const r = await post('/attendance/missing-alerts', { date });
      toast(`${t('alertsSent')}: ${num(r.notified.length)}`);
      refresh();
    } catch (err) { fail(err); }
  };
}
