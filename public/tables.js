// Shared table tools for every data table in the app: search, sort, column visibility, paging,
// row and bulk selection, CSV export, and view / edit / delete actions.
// A table opts in by sitting in a .table-wrap. Tables with a checkbox of their own are left alone.
// Wrappers may declare data-api="/employees" (enables delete and bulk edit) and rows data-id="12".
import { S, $, $$, t, esc, norm, del, post, toast, fail, modal, refresh, statusText, deptName, opts, field, formValues, exportDialog, ic, confirmAction, ensureApiToken, syncDateLabels } from './core.js';

const PAGE_SIZES = [25, 50, 100];
const EMPLOYEE_STATUSES = ['Active', 'Inactive', 'Suspended', 'On Notice', 'Left'];

/** Fields that bulk edit may change, per API path. Only listed fields can be changed in bulk. */
const BULK = {
  '/employees': () => [
    { key: 'status', label: t('status'), options: EMPLOYEE_STATUSES.map((s) => ({ v: s, l: statusText(s) })) },
    { key: 'maritalStatus', label: t('maritalStatus'), options: [{ v: 'Single', l: t('single') }, { v: 'Married', l: t('married') }] },
    { key: 'departmentId', label: t('department'), options: (S.meta?.departments ?? []).map((d) => ({ v: String(d.id), l: deptName(d) })) },
  ],
};

const rowIdOf = (tr) => tr.dataset.id ?? tr.querySelector('[data-edit]')?.dataset.edit ?? tr.querySelector('[data-del]')?.dataset.del ?? null;
const cellText = (c) => (c ? c.textContent.replace(/\s+/g, ' ').trim() : '');
const sortValue = (s) => {
  const n = Number(String(s).replace(/[,\s]/g, ''));
  return Number.isFinite(n) && s !== '' ? n : null;
};

class TableTool {
  constructor(wrap, table, index) {
    this.wrap = wrap;
    this.table = table;
    this.api = wrap.dataset.api || '';
    this.body = table.tBodies[0];
    this.headRow = table.tHead.rows[0];
    this.labels = [...this.headRow.cells].map((th) => cellText(th));
    // Columns the page marks data-lock (identity/selection essentials) can never be hidden.
    this.lockedCols = new Set([...this.headRow.cells].map((th, i) => (th.hasAttribute('data-lock') ? i : -1)).filter((i) => i >= 0));
    this.rows = [...this.body.rows].filter((tr) => tr.cells.length > 0);
    // Tables without a real id still get selection and export; they never reach the API (no data-api).
    if (!this.api) this.rows.forEach((tr, i) => { if (rowIdOf(tr) === null) tr.dataset.id = `row-${i}`; });
    this.hasIds = this.rows.some((tr) => rowIdOf(tr) !== null);
    this.hasSelection = true; // every table gets individual + header bulk-selection checkboxes
    this.offset = this.hasSelection ? 1 : 0;
    this.pageActions = this.rows.some((tr) => tr.querySelector('td.actions') || tr.querySelector('[data-et],[data-dt],[data-de],[data-dd],[data-bd],[data-me],[data-md],[data-sub],[data-rename],[data-delp],[data-cancel],[data-daily-edit],[data-daily-mark],[data-act]'));
    this.key = `tt:${location.hash.split('?')[0]}|${index}|${this.labels.join('|').slice(0, 120)}`;
    const saved = this.load();
    this.state = { q: '', sort: null, page: 0, size: saved.size ?? 25, hidden: new Set(saved.hidden ?? []), selected: new Set(), last: null };
    this.searchText = new Map(this.rows.map((tr) => [tr, norm(tr.textContent)]));
  }

  load() { try { return JSON.parse(localStorage.getItem(this.key)) ?? {}; } catch { return {}; } }
  save() { try { localStorage.setItem(this.key, JSON.stringify({ size: this.state.size, hidden: [...this.state.hidden] })); } catch { /* storage may be blocked */ } }

  init() {
    const { table, headRow, rows } = this;
    // selection column
    if (this.hasSelection) {
      const th = document.createElement('th');
      th.className = 'tt-c tt-select';
      th.innerHTML = `<input type="checkbox" class="tt-all" aria-label="${esc(t('selectAll'))}">`;
      headRow.insertBefore(th, headRow.firstChild);
      rows.forEach((tr) => {
        const td = document.createElement('td');
        td.className = 'tt-c tt-select';
        const id = rowIdOf(tr);
        td.innerHTML = id !== null ? `<input type="checkbox" value="${esc(id)}" aria-label="${esc(t('selectAll'))} ${esc(id)}">` : '';
        tr.insertBefore(td, tr.firstChild);
      });
    }
    // actions column — only when the page did not declare its own (D09)
    if (!this.pageActions && !this.wrap.hasAttribute('data-tt-actions')) {
    const ath = document.createElement('th');
    ath.className = 'tt-c tt-act';
    ath.setAttribute('aria-label', t('actions') || '');
    headRow.appendChild(ath);
    rows.forEach((tr) => {
      const td = document.createElement('td');
      td.className = 'tt-c tt-act';
      const id = rowIdOf(tr);
      td.innerHTML = `<button type="button" class="btn sm icon-only" data-tt="view" aria-label="${esc(t('view'))}" data-tip="${esc(t('view'))}" data-tip-pos="top">${ic('eye')}</button>` +
        (this.hasEdit(tr) ? ` <button type="button" class="btn sm icon-only" data-tt="edit" aria-label="${esc(t('edit'))}" data-tip="${esc(t('edit'))}" data-tip-pos="top">${ic('pencil')}</button>` : '') +
        (this.api && id !== null ? ` <button type="button" class="btn sm icon-only danger" data-tt="delete" aria-label="${esc(t('delete'))}" data-tip="${esc(t('delete'))}" data-tip-pos="top">${ic('trash')}</button>` : '');
      tr.appendChild(td);
    });
    }
    // sortable headers
    [...headRow.cells].forEach((th, i) => {
      if (th.classList.contains('tt-c')) return;
      th.dataset.col = String(i - this.offset);
      th.tabIndex = 0;
      th.classList.add('tt-sort');
    });
    // toolbar above, selection bar and pager below
    const bar = document.createElement('div');
    bar.className = 'tt-bar';
    bar.innerHTML = `
      ${this.wrap.hasAttribute('data-tt-nosearch') ? '' : `<input type="search" class="tt-q" placeholder="${esc(t('pageSearch'))}" aria-label="${esc(t('pageSearch'))}">`}
      <span class="tt-count muted small" aria-live="polite"></span>
      <span class="tt-spacer"></span>
      <details class="tt-cols"><summary class="btn sm icon-only" aria-label="${esc(t('columns'))}" data-tip="${esc(t('columns'))}">${ic('columns')}</summary>
        <div class="tt-colmenu"><div class="tt-colmenu-list">${this.labels.map((l, i) => (this.labels.length && i >= 0 && l !== '' ? `<label class="tt-colrow${this.lockedCols.has(i) ? ' locked' : ''}"${this.lockedCols.has(i) ? ` title="${esc(t('columnRequired'))}"` : ''}><input type="checkbox" data-col="${i}" ${this.lockedCols.has(i) ? 'checked disabled' : (this.state.hidden.has(i) ? '' : 'checked')} aria-label="${esc(l)}"><span class="tt-colname" title="${esc(l)}">${esc(l)}</span><span class="tt-collock">${this.lockedCols.has(i) ? ic('lock', 'sm') : ''}</span></label>` : '')).join('')}</div>
          <div class="tt-colmenu-foot"><button type="button" class="btn sm ghost" data-colact="show-all">${esc(t('showAllColumns'))}</button><button type="button" class="btn sm ghost" data-colact="reset">${esc(t('defaultColumns'))}</button></div>
        </div>
      </details>
      ${this.wrap.hasAttribute('data-tt-noexport') ? '' : `<button type="button" class="btn sm icon-only" data-tt="export" aria-label="${esc(t('export'))}" data-tip="${esc(t('export'))}">${ic('download')}</button>`}`;
    const sel = document.createElement('div');
    sel.className = 'tt-sel';
    sel.hidden = true;
    sel.setAttribute('role', 'region');
    sel.setAttribute('aria-label', t('selected'));
    sel.innerHTML = `<strong class="tt-selcount"></strong>
      <button type="button" class="btn sm icon-only" data-tt="clear" aria-label="${esc(t('clearSelection'))}" data-tip="${esc(t('clearSelection'))}">${ic('x')}</button>
      <button type="button" class="btn sm icon-only" data-tt="export-sel" aria-label="${esc(t('exportSelected'))}" data-tip="${esc(t('exportSelected'))}">${ic('download')}</button>
      ${this.api && BULK[this.api] ? `<button type="button" class="btn sm icon-only primary" data-tt="bulk" aria-label="${esc(t('bulkEdit'))}" data-tip="${esc(t('bulkEdit'))}">${ic('sliders')}</button>` : ''}
      ${this.api ? `<button type="button" class="btn sm icon-only danger" data-tt="bulk-del" aria-label="${esc(t('delete'))}" data-tip="${esc(t('delete'))}">${ic('trash')}</button>` : ''}`;
    const pager = document.createElement('div');
    pager.className = 'tt-pager';
    pager.innerHTML = `<label class="small muted">${esc(t('rowsPerPage'))} <select class="tt-size">${PAGE_SIZES.map((n) => `<option value="${n}" ${n === this.state.size ? 'selected' : ''}>${n}</option>`).join('')}</select></label>
      <span class="tt-spacer"></span><span class="tt-range small muted"></span>
      <button type="button" class="btn sm icon-only" data-tt="prev" aria-label="${esc(t('previous'))}" data-tip="${esc(t('previous'))}">${ic(S.lang === 'ar' ? 'chev-r' : 'chev-l')}</button>
      <button type="button" class="btn sm icon-only" data-tt="next" aria-label="${esc(t('next'))}" data-tip="${esc(t('next'))}">${ic(S.lang === 'ar' ? 'chev-l' : 'chev-r')}</button>`;
    this.wrap.before(bar, sel);
    this.wrap.after(pager);
    this.bar = bar; this.sel = sel; this.pager = pager;
    this.wire();
    this.render();
  }

  hasEdit(tr) {
    return !!tr.querySelector('[data-edit]') || [...tr.querySelectorAll('button')].some((b) => b.dataset.tt === 'edit' || b.textContent.trim() === t('edit')) || !!tr.querySelector('a[href^="#/employees/"]');
  }

  visibleRows() {
    return this.order.filter((tr) => this.matches(tr));
  }
  matches(tr) {
    return !this.state.q || this.searchText.get(tr).includes(norm(this.state.q));
  }
  idOf(tr) { return rowIdOf(tr); }
  selectedRows() { return this.rows.filter((tr) => this.state.selected.has(String(this.idOf(tr)))); }

  wire() {
    const { wrap, bar, sel, pager, headRow, body } = this;
    bar.querySelector('.tt-q')?.addEventListener('input', (e) => { this.state.q = e.target.value; this.state.page = 0; this.render(); });
    bar.querySelectorAll('.tt-colmenu input[data-col]').forEach((cb) => cb.addEventListener('change', () => {
      const i = Number(cb.dataset.col);
      cb.checked ? this.state.hidden.delete(i) : this.state.hidden.add(i);
      this.save(); this.render();
    }));
    // column menu: show-all / reset-to-default, plus outside-click and Escape dismissal
    const colsDetails = bar.querySelector('.tt-cols');
    const syncColChecks = () => bar.querySelectorAll('.tt-colmenu input[data-col]').forEach((cb) => { const i = Number(cb.dataset.col); cb.checked = this.lockedCols.has(i) || !this.state.hidden.has(i); });
    bar.querySelector('[data-colact="show-all"]')?.addEventListener('click', () => { this.state.hidden.clear(); this.save(); syncColChecks(); this.render(); });
    bar.querySelector('[data-colact="reset"]')?.addEventListener('click', () => {
      this.state.hidden.clear(); this.state.size = 25; this.state.page = 0; this.state.q = ''; this.state.sort = null;
      this.save(); syncColChecks();
      const si = pager.querySelector('.tt-size'); if (si) si.value = '25';
      const q = bar.querySelector('.tt-q'); if (q) q.value = '';
      this.render();
    });
    const closeCols = (e) => {
      if (!colsDetails.isConnected) { document.removeEventListener('click', closeCols); document.removeEventListener('keydown', closeCols); return; }
      if (!colsDetails.open) return;
      if (e.type === 'keydown' && e.key !== 'Escape') return;
      if (e.type === 'click' && colsDetails.contains(e.target)) return;
      colsDetails.open = false;
    };
    document.addEventListener('click', closeCols);
    document.addEventListener('keydown', closeCols);
    // Flip above the button when there is not enough room below it.
    colsDetails.addEventListener('toggle', () => {
      if (!colsDetails.open) return;
      const r = colsDetails.querySelector('summary').getBoundingClientRect();
      const h = colsDetails.querySelector('.tt-colmenu').getBoundingClientRect().height;
      colsDetails.classList.toggle('up', r.bottom + h + 12 > window.innerHeight && r.top - h - 12 > 0);
    });
    bar.querySelector('[data-tt="export"]')?.addEventListener('click', () => this.exportTable(this.visibleRows()));
    pager.querySelector('.tt-size').addEventListener('change', (e) => { this.state.size = Number(e.target.value); this.state.page = 0; this.save(); this.render(); });
    pager.querySelector('[data-tt="prev"]').addEventListener('click', () => { this.state.page = Math.max(0, this.state.page - 1); this.render(); });
    pager.querySelector('[data-tt="next"]').addEventListener('click', () => { this.state.page += 1; this.render(); });
    // sort on header click or Enter
    headRow.addEventListener('click', (e) => { const th = e.target.closest('th.tt-sort'); if (th) this.sortBy(Number(th.dataset.col)); });
    headRow.addEventListener('keydown', (e) => { const th = e.target.closest?.('th.tt-sort'); if (th && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); this.sortBy(Number(th.dataset.col)); } });
    // header select-all: every row that matches the filter, across pages
    headRow.querySelector('.tt-all')?.addEventListener('change', (e) => {
      this.visibleRows().forEach((tr) => {
        const id = String(this.idOf(tr));
        if (id === 'null') return;
        e.target.checked ? this.state.selected.add(id) : this.state.selected.delete(id);
      });
      this.render();
    });
    // row checkboxes with shift-click range
    body.addEventListener('click', (e) => {
      const tr = e.target.closest('tr');
      if (!tr) return;
      const cb = e.target.closest('td.tt-select input[type=checkbox]');
      if (cb) {
        const list = this.visibleRows().filter((r) => !r.hidden);
        const idx = list.indexOf(tr);
        const id = String(this.idOf(tr));
        if (e.shiftKey && this.state.last !== null && idx >= 0) {
          const [a, b] = [Math.min(this.state.last, idx), Math.max(this.state.last, idx)];
          list.slice(a, b + 1).forEach((r) => { const rid = String(this.idOf(r)); cb.checked ? this.state.selected.add(rid) : this.state.selected.delete(rid); });
        } else {
          cb.checked ? this.state.selected.add(id) : this.state.selected.delete(id);
        }
        this.state.last = idx;
        this.render();
        return;
      }
      const act = e.target.closest('button[data-tt]');
      if (act) this.rowAction(tr, act.dataset.tt);
    });
    // selection bar
    sel.querySelector('[data-tt="clear"]').addEventListener('click', () => { this.state.selected.clear(); this.render(); });
    sel.querySelector('[data-tt="export-sel"]').addEventListener('click', () => this.exportTable(this.selectedRows()));
    sel.querySelector('[data-tt="bulk-del"]')?.addEventListener('click', () => this.bulkDelete());
    sel.querySelector('[data-tt="bulk"]')?.addEventListener('click', () => this.bulkEdit());
  }

  sortBy(col) {
    const s = this.state.sort;
    if (!s || s.col !== col) this.state.sort = { col, dir: 1 };
    else if (s.dir === 1) this.state.sort = { col, dir: -1 };
    else this.state.sort = null;
    this.state.page = 0;
    this.wrap.querySelectorAll('th.tt-sort').forEach((th) => {
      if (this.state.sort && Number(th.dataset.col) === this.state.sort.col) th.setAttribute('aria-sort', this.state.sort.dir === 1 ? 'ascending' : 'descending');
      else th.removeAttribute('aria-sort');
    });
    this.render();
  }

  applyOrder() {
    const s = this.state.sort;
    this.order = [...this.rows];
    if (s) {
      const idx = s.col + this.offset;
      this.order.sort((a, b) => {
        const x = cellText(a.cells[idx]);
        const y = cellText(b.cells[idx]);
        const nx = sortValue(x); const ny = sortValue(y);
        const c = nx !== null && ny !== null ? nx - ny : x.localeCompare(y, undefined, { numeric: true, sensitivity: 'base' });
        return c * s.dir;
      });
    }
    this.order.forEach((tr) => this.body.appendChild(tr));
  }

  render() {
    this.applyOrder();
    const filtered = this.visibleRows();
    const pages = Math.max(1, Math.ceil(filtered.length / this.state.size));
    this.state.page = Math.min(this.state.page, pages - 1);
    const start = this.state.page * this.state.size;
    const shown = new Set(filtered.slice(start, start + this.state.size));
    this.rows.forEach((tr) => {
      tr.hidden = !shown.has(tr);
      tr.classList.toggle('tt-selected', this.state.selected.has(String(this.idOf(tr))));
      const cb = tr.querySelector('td.tt-select input[type=checkbox]');
      if (cb) cb.checked = this.state.selected.has(String(this.idOf(tr)));
      [...tr.cells].forEach((c, i) => { if (!c.classList.contains('tt-c')) c.hidden = this.state.hidden.has(i - this.offset); });
    });
    [...this.headRow.cells].forEach((th, i) => {
      if (!th.classList.contains('tt-c')) {
        th.hidden = this.state.hidden.has(i - this.offset);
        const s = this.state.sort;
        th.setAttribute('aria-sort', s && s.col === i - this.offset ? (s.dir === 1 ? 'ascending' : 'descending') : 'none');
      }
    });
    // header checkbox state over the filtered set
    const all = this.headRow.querySelector('.tt-all');
    if (all) {
      const ids = filtered.map((tr) => String(this.idOf(tr)));
      const n = ids.filter((id) => this.state.selected.has(id)).length;
      all.checked = ids.length > 0 && n === ids.length;
      all.indeterminate = n > 0 && n < ids.length;
    }
    const count = this.state.selected.size;
    this.sel.hidden = count === 0;
    this.sel.querySelector('.tt-selcount').textContent = `${count} ${t('selected')}`;
    this.bar.querySelector('.tt-count').textContent = `${filtered.length} / ${this.rows.length}`;
    const from = filtered.length ? start + 1 : 0;
    const to = Math.min(start + this.state.size, filtered.length);
    this.pager.querySelector('.tt-range').textContent = `${from}–${to} ${t('of')} ${filtered.length}`;
    this.pager.querySelector('[data-tt="prev"]').disabled = this.state.page <= 0;
    this.pager.querySelector('[data-tt="next"]').disabled = this.state.page >= pages - 1;
    this.pager.hidden = this.rows.length <= PAGE_SIZES[0] && this.state.size === PAGE_SIZES[0];
  }

  // ----- row actions -----
  rowAction(tr, what) {
    const id = this.idOf(tr);
    if (what === 'view') return this.view(tr);
    if (what === 'edit') {
      const b = tr.querySelector('[data-edit]') ?? [...tr.querySelectorAll('button')].find((x) => !x.closest('.tt-act') && (x.dataset.tt === 'edit' || x.textContent.trim() === t('edit')));
      if (b) return b.click();
      const a = tr.querySelector('a[href^="#/employees/"]');
      if (a) location.hash = a.getAttribute('href');
      return undefined;
    }
    if (what === 'delete') return this.deleteOne(id);
    return undefined;
  }

  view(tr) {
    const rowsHtml = [...tr.cells].map((c, i) => {
      if (c.classList.contains('tt-c')) return '';
      const label = this.labels[i - this.offset] ?? '';
      return label ? `<tr><th scope="row">${esc(label)}</th><td>${esc(cellText(c)) || '—'}</td></tr>` : '';
    }).join('');
    const title = cellText(tr.cells[this.offset]) || t('view');
    modal(title, `<table class="tt-view"><tbody>${rowsHtml}</tbody></table>`, { wide: false });
  }

  async deleteOne(id) {
    if (!this.api || id === null) return;
    const tr = this.rows.find((r) => String(this.idOf(r)) === String(id));
    const name = tr ? (cellText(tr.cells[this.offset]) || String(id)) : String(id);
    if (!(await confirmAction(`${t('delete')} “${name}”? ${t('cannotUndo')}`))) return;
    try {
      await del(`${this.api}/${id}`);
      toast(`${t('deleted')} ✓`);
      refresh();
    } catch (e) { fail(e); }
  }

  async bulkDelete() {
    const list = this.selectedRows();
    if (!list.length) return;
    const names = list.slice(0, 3).map((tr) => cellText(tr.cells[this.offset]) || String(this.idOf(tr)));
    if (!(await confirmAction(`${t('delete')} ${list.length} ${t('selected')}: ${names.join(', ')}${list.length > 3 ? '…' : ''}? ${t('cannotUndo')}`))) return;
    const failed = [];
    let ok = 0;
    for (const tr of list) {
      try { await del(`${this.api}/${this.idOf(tr)}`); ok += 1; } catch (e) { failed.push(`${cellText(tr.cells[this.offset])}: ${e.message}`); }
    }
    if (failed.length) toast(`${t('deleted')}: ${ok} · ${t('failed')}: ${failed.length} — ${failed.slice(0, 2).join(' · ')}`, 'err');
    else toast(`${t('deleted')}: ${ok} ✓`);
    refresh();
  }

  bulkEdit() {
    const fields = BULK[this.api]();
    const ids = [...this.state.selected];
    const html = `<form id="bulkf" class="form-grid">
      <p class="small muted" style="grid-column:1/-1">${esc(t('bulkEditHint'))} · ${ids.length} ${esc(t('selected'))}</p>
      ${field(t('chooseValue'), `<select name="key" required>${opts(fields, 'key', (f) => f.label, '', t('chooseValue'))}</select>`, true)}
      ${fields.map((f) => `<div data-f="${esc(f.key)}" hidden>${field(f.label, `<select name="v-${esc(f.key)}">${opts(f.options, 'v', (o) => o.l, '', t('chooseValue'))}</select>`)}</div>`).join('')}
      <div style="grid-column:1/-1" class="row"><button class="btn primary" type="submit">${esc(t('apply'))}</button></div></form>`;
    modal(t('bulkEdit'), html, {
      onMount: (ov, close) => {
        const form = $('#bulkf', ov);
        const show = () => {
          const k = form.elements.key.value;
          ov.querySelectorAll('[data-f]').forEach((d) => { d.hidden = d.dataset.f !== k; });
        };
        form.elements.key.addEventListener('change', show);
        form.onsubmit = async (e) => {
          e.preventDefault();
          const v = formValues(form);
          const key = v.key;
          const value = v[`v-${key}`];
          if (!key || value === undefined || value === '') return toast(t('chooseValue'), 'err');
          try {
            const r = await post(`${this.api}/bulk-update`, { ids: ids.map(Number), set: { [key]: value } });
            if (r.failed.length) toast(`${t('failed')}: ${r.failed.length} — ${r.failed[0].message}`, 'err');
            else toast(`${t('bulkDone')}: ${r.updated.length} ✓`);
            this.state.selected.clear();
            close();
            refresh();
          } catch (err) { fail(err); }
        };
      },
    });
  }

  exportTable(list) {
    if (!list.length) return toast(t('noRowsSelected'), 'err');
    const cols = [...this.headRow.cells].map((c, i) => ({ c, i })).filter(({ c, i }) => !c.classList.contains('tt-c') && !this.state.hidden.has(i - this.offset));
    const labels = cols.map(({ c }) => cellText(c));
    const rows = list.map((tr) => cols.map(({ i }) => cellText(tr.cells[i])));
    const base = (location.hash.split('/')[1] || 'table').split('?')[0];
    const stamp = new Date().toISOString().slice(0, 10);
    const saveBlob = (blob, name) => {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = name;
      document.body.appendChild(a);
      a.click();
      setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 0);
    };
    exportDialog({
      pathKey: 'table',
      serverHeaders: false,
      title2: t(base) !== base ? t(base) : base,
      onExport: async (o) => {
        if (o.format === 'csv') {
          const esc2 = (v) => { let s = String(v ?? ''); if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`; s = s.replace(/"/g, '""'); return /[",\n]/.test(s) ? `"${s}"` : s; };
          const lines = [];
          if (o.line1) lines.push(esc2(o.line1));
          const l2 = [o.line2, o.showDate ? stamp : ''].filter(Boolean).join(' · ');
          if (l2) lines.push(esc2(l2));
          if (lines.length) lines.push('');
          lines.push(labels.map(esc2).join(','));
          rows.forEach((r) => lines.push(r.map(esc2).join(',')));
          if (o.footer) { lines.push(''); lines.push(esc2(o.footer)); }
          saveBlob(new Blob([String.fromCharCode(0xFEFF) + lines.join('\n')], { type: 'text/csv;charset=utf-8' }), `${base}-${stamp}.csv`);
          return;
        }
        const token = await ensureApiToken();
        const res = await fetch('/api/export/table', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...(token ? { 'X-Attendance-Token': token } : {}) },
          body: JSON.stringify({ ...o, columns: labels, rows }),
        });
        if (!res.ok) {
          const data = await res.json().catch(() => ({}));
          throw new Error(data.error?.message || t('export'));
        }
        saveBlob(await res.blob(), `${base}-${stamp}.${o.format === 'xlsx' ? 'xlsx' : 'pdf'}`);
      },
    });
  }
}

/** Upgrades every eligible table in `root`. Safe to call again after a re-render: each table is only upgraded once. */
/** Monthly sheet matrix: checkbox selection only (no search/sort/paging — the matrix stays whole). */
function enhanceSheetSelection(wrap) {
  if (wrap.dataset.ttSheet) return;
  const table = wrap.querySelector(':scope > table');
  if (!table?.tHead || !table.tBodies[0]) return;
  wrap.dataset.ttSheet = '1';
  wrap.classList.add('tt-sheet-sel');
  const headRow = table.tHead.rows[0];
  const empIdOf = (tr) => { const a = tr.querySelector('a[href^="#/employees/"]'); return a ? a.getAttribute('href').split('/').pop() : null; };
  const rows = [...table.tBodies[0].rows].filter((tr) => empIdOf(tr) !== null);
  if (!rows.length) return;
  const th = document.createElement('th');
  th.className = 'tt-c tt-select';
  th.innerHTML = `<input type="checkbox" aria-label="${esc(t('selectAll'))}">`;
  headRow.insertBefore(th, headRow.firstChild);
  rows.forEach((tr) => {
    const td = document.createElement('td');
    td.className = 'tt-c tt-select';
    const name = tr.querySelector('.sticky-col-name')?.textContent?.trim() || empIdOf(tr) || '';
    td.innerHTML = `<input type="checkbox" class="tt-sheet-row" value="${esc(empIdOf(tr))}" aria-label="${esc(t('selectEmployee'))} ${esc(name)}">`;
    tr.insertBefore(td, tr.firstChild);
  });
  const bar = document.createElement('div');
  bar.className = 'tt-sel';
  bar.hidden = true;
  bar.setAttribute('role', 'region');
  bar.setAttribute('aria-label', t('selected'));
  bar.innerHTML = `<strong class="tt-selcount"></strong>
    <button type="button" class="btn sm icon-only" data-sh="clear" aria-label="${esc(t('clearSelection'))}" data-tip="${esc(t('clearSelection'))}">${ic('x')}</button>
    <button type="button" class="btn sm icon-only" data-sh="export-sel" aria-label="${esc(t('exportSelected'))}" data-tip="${esc(t('exportSelected'))}">${ic('download')}</button>`;
  wrap.before(bar);
  const boxes = () => [...wrap.querySelectorAll('tbody input[type=checkbox]')];
  const sync = () => {
    const all = boxes();
    const sel = all.filter((b) => b.checked);
    bar.hidden = sel.length === 0;
    bar.querySelector('.tt-selcount').textContent = `${sel.length} ${t('selected')}`;
    const head = th.querySelector('input');
    head.checked = sel.length > 0 && sel.length === all.length;
    head.indeterminate = sel.length > 0 && sel.length < all.length;
    rows.forEach((tr) => tr.classList.toggle('tt-selected', tr.querySelector('input[type=checkbox]')?.checked));
  };
  th.querySelector('input').addEventListener('change', (e) => { boxes().forEach((b) => { b.checked = e.target.checked; }); sync(); });
  wrap.addEventListener('change', (e) => { if (e.target.matches('tbody input[type=checkbox]')) sync(); });
  bar.querySelector('[data-sh="clear"]').addEventListener('click', () => { boxes().forEach((b) => { b.checked = false; }); sync(); });
  bar.querySelector('[data-sh="export-sel"]').addEventListener('click', () => {
    const ids = new Set(boxes().filter((b) => b.checked).map((b) => b.value));
    const cols = [...headRow.cells].map((c, i) => ({ c, i })).filter(({ c }) => !c.classList.contains('tt-c'));
    const escCsv = (v) => { let x = String(v ?? ''); if (/^[=+\-@\t\r]/.test(x)) x = `'${x}`; x = x.replace(/"/g, '""'); return /[",\n]/.test(x) ? `"${x}"` : x; };
    const lines = [cols.map(({ c }) => escCsv(cellText(c))).join(',')];
    rows.forEach((tr) => { if (!ids.has(empIdOf(tr))) return; lines.push(cols.map(({ i }) => escCsv(cellText(tr.cells[i]))).join(',')); });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([String.fromCharCode(0xFEFF) + lines.join('\n')], { type: 'text/csv;charset=utf-8' }));
    a.download = `monthly-sheet-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 0);
  });
}

export function enhanceTables(root) {
  try { syncDateLabels(document); } catch { /* date day labels are optional */ }
  $$('.table-wrap', root).forEach((wrap, i) => {
    if (wrap.dataset.tt) return;
    if (wrap.classList.contains('sheet')) { try { enhanceSheetSelection(wrap); } catch (e) { console.warn('sheet selection skipped', e); } return; }
    if (wrap.closest('.dialog, .overlay')) return; // dialogs keep their own controls (no .modal class exists)
    const table = wrap.querySelector(':scope > table');
    if (!table || !table.tHead || !table.tBodies[0] || table.tBodies[0].rows.length === 0) return;
    if (table.querySelector('input[type=checkbox]')) return; // the table already has its own selection
    wrap.dataset.tt = '1';
    try { new TableTool(wrap, table, i).init(); } catch (e) { console.warn('table tools skipped', e); }
  });
}
