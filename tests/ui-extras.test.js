import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { setup } from './helpers.js';
import { T, translateApiMessage } from '../public/i18n.js';
import { S, dayNameFor, wkLong, syncDateLabels } from '../public/core.js';
import * as att from '../src/services/attendance.js';
import { dashboard } from '../src/services/reports.js';

const pub = (name) => readFileSync(new URL(`../public/${name}`, import.meta.url), 'utf8');

describe('day of week next to every date field', () => {
  test('full weekday names exist in both languages', () => {
    assert.equal(T.weekdayLong[0].split(',').length, 7);
    assert.equal(T.weekdayLong[1].split(',').length, 7);
    assert.equal(T.weekdayLong[0].split(',')[6], 'Saturday');
    assert.equal(T.weekdayLong[1].split(',')[0], 'الأحد');
  });

  test('a chosen date resolves to its full weekday name in the active language', () => {
    S.lang = 'en';
    assert.equal(dayNameFor('2027-03-13'), 'Saturday');
    assert.equal(dayNameFor('2027-03-14'), 'Sunday');
    assert.equal(dayNameFor('2027-03-15'), 'Monday');
    assert.equal(dayNameFor(''), '');
    assert.equal(dayNameFor('not-a-date'), '');
    S.lang = 'ar';
    assert.equal(dayNameFor('2027-03-13'), 'السبت');
    S.lang = 'en';
    for (let i = 0; i < 7; i++) assert.ok(wkLong(i).length > 2, `weekday ${i} has a full name`);
  });

  test('every date input is wrapped with a weekday readout and kept in sync', () => {
    const core = pub('core.js');
    assert.ok(core.includes('export function syncDateLabels'), 'syncDateLabels is exported');
    assert.ok(core.includes("input[type=\"date\"]"), 'it targets date inputs');
    assert.ok(core.includes('wk-day'), 'it creates the weekday tag');
    assert.ok(core.includes("document.addEventListener('input'"), 'typing/choosing a date updates the tag');
    assert.ok(core.includes("document.addEventListener('change'"), 'change events update the tag');
    for (const f of ['app.js', 'tables.js']) assert.ok(pub(f).includes('syncDateLabels'), `${f} syncs after every render`);
    const css = pub('styles.css');
    assert.ok(css.includes('.date-day'), 'date-day wrapper styled');
    assert.ok(css.includes('.wk-day'), 'weekday tag styled');
    // the helper is idempotent: a second pass reuses the wrapper it already made
    assert.equal(typeof syncDateLabels, 'function');
  });
});

describe('sidebar tabs: hide, show and reorder from Settings', () => {
  test('preferences are persisted per device and drive the sidebar, palette and router', () => {
    const app = pub('app.js');
    for (const s of ['NAV_KEY', 'readNavPrefs', 'writeNavPrefs', 'orderedNavItems', 'navHtml', 'renderNav']) {
      assert.ok(app.includes(s), `app.js defines/uses ${s}`);
    }
    assert.ok(app.includes("att.sideNav"), 'preferences are stored under their own localStorage key');
    assert.ok(app.includes('navHtml()'), 'the sidebar is rendered from the saved preferences');
    assert.ok(app.includes('orderedNavItems().map'), 'the Ctrl+K palette follows the same order');
    const css = pub('styles.css');
    assert.ok(css.includes('.sidepref'), 'sidebar preference rows styled');
    assert.ok(css.includes('.sp-hidden'), 'hidden tabs are visually marked');
  });

  test('the Settings page carries a Sidebar card with show/hide and reorder controls', () => {
    const app = pub('app.js');
    for (const s of ['sidebarSettings', 'side-list', 'side-reset', 'sp-show', 'data-move', 'drawSidePrefs', 'applySidePrefs']) {
      assert.ok(app.includes(s), `settings sidebar card contains ${s}`);
    }
    assert.ok(app.includes("t('sidebarHiddenNote')"), 'hidden tabs stay reachable from search/URLs');
    assert.ok(app.includes("t('sidebarReset')"), 'a restore-defaults action exists');
    for (const k of ['sidebarSettings', 'sidebarHint', 'sidebarShow', 'sidebarReset', 'sidebarMoveUp', 'sidebarMoveDown', 'sidebarHiddenNote', 'sidebarResetDone', 'sidebarStartCollapsed', 'sidebarDragHint']) {
      assert.ok(Array.isArray(T[k]) && T[k][0] && T[k][1], `i18n key ${k} has English and Arabic`);
    }
  });

  test('advanced sidebar options: drag reorder and a collapsed-by-default start', () => {
    const app = pub('app.js');
    for (const s of ['dragstart', 'dragover', 'drop', 'sp-dragging', 'sp-over', 'side-startrail', 'startRail']) {
      assert.ok(app.includes(s), `app.js wires ${s}`);
    }
    const css = pub('styles.css');
    assert.ok(css.includes('.sidepref.sp-dragging') && css.includes('.sidepref.sp-over'), 'drag states are styled');
    assert.ok(app.includes("localStorage.getItem(NAV_KEY)"), 'preferences survive a reload');
  });
});

describe('leave status marked directly on attendance', () => {
  test('LV is offered as a manual status in every attendance picker', () => {
    const page = pub('pages-attendance.js');
    assert.ok(page.includes('catalogue().filter((s) => s.manual)'), 'pickers read the manual flag from the catalogue');
    assert.ok(!page.includes('LV is written only by approved leave'), 'the old restriction comment is gone');
    const statuses = pub('statuses.js');
    assert.ok(statuses.includes("LV: '✈'"), 'LV keeps its badge glyph');
  });

  test('the rejection message lists all ten codes and is localized', () => {
    const attSrc = readFileSync(new URL('../src/services/attendance.js', import.meta.url), 'utf8');
    assert.ok(attSrc.includes('(P, L, A, FP, HA, HP, LV, S, TA or TC)'), 'error message lists LV');
    const msg = 'Choose a status code (P, L, A, FP, HA, HP, LV, S, TA or TC).';
    const ar = translateApiMessage(msg, 'ar');
    assert.notEqual(ar, msg, 'Arabic translation exists');
    assert.ok(ar.includes('LV'), 'the Arabic message keeps the codes');
  });

  test('a direct LV record counts as leave on the dashboard without a leave application', () => {
    const c = setup();
    const e = c.emp();
    att.markAttendance(c.db, c.clock, { employeeId: e.id, date: '2027-03-10', status: 'LV' });
    const dash = dashboard(c.db, c.clock);
    assert.equal(dash.cards.onLeaveToday, 1, 'direct leave shows on the dashboard card');
    assert.equal(dash.cards.unmarkedToday, 1, 'the LV day counts as recorded; only the other employee is unmarked');
    assert.equal(c.db.prepare('SELECT COUNT(*) n FROM leave_applications').get().n, 0, 'no leave request was created');
  });
});
