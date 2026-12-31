import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { setup } from './helpers.js';
import { peopleService } from '../src/services/people.js';

const pub = (name) => readFileSync(new URL(`../public/${name}`, import.meta.url), 'utf8');

describe('employees experience: combined filters', () => {
  test('designation, branch, marital, manager and joining-range filters combine', () => {
    const { db, dept, mgr, emp } = setup();
    const hq = peopleService.createBranch(db, { nameEn: 'Head Office' });
    const remote = peopleService.createBranch(db, { nameEn: 'Remote' });
    const analyst = peopleService.createDesignation(db, { nameEn: 'Analyst' });
    const engineer = peopleService.createDesignation(db, { nameEn: 'Engineer' });

    const a = emp({ firstName: 'Aya', lastName: 'One', designationId: analyst.id, branchId: hq.id, maritalStatus: 'Married', joiningDate: '2024-02-01' });
    emp({ firstName: 'Ben', lastName: 'Two', designationId: analyst.id, branchId: remote.id, maritalStatus: 'Single', joiningDate: '2024-06-01' });
    emp({ firstName: 'Cid', lastName: 'Three', designationId: engineer.id, branchId: hq.id, maritalStatus: 'Married', joiningDate: '2026-01-15' });
    emp({ firstName: 'Dee', lastName: 'Four', designationId: analyst.id, branchId: hq.id, maritalStatus: 'Married', reportsToId: null, joiningDate: '2023-05-01' });

    const ids = (f) => peopleService.list(db, f).rows.map((r) => r.id);
    const has = (f, id) => ids(f).includes(id);

    assert.ok(has({ designationId: analyst.id }, a.id));
    assert.ok(!has({ designationId: analyst.id, branchId: remote.id }, a.id), 'branch narrows designation filter');
    assert.ok(has({ designationId: analyst.id, branchId: hq.id, maritalStatus: 'Married' }, a.id));
    assert.ok(!has({ designationId: analyst.id, branchId: hq.id, maritalStatus: 'Single' }, a.id), 'marital status narrows further');
    // manager filter: mgr (Mona) manages a, Ben, Cid but not Dee
    assert.ok(has({ reportsToId: mgr.id }, a.id));
    assert.ok(!has({ reportsToId: mgr.id, joiningFrom: '2024-03-01' }, a.id), 'joining-from excludes earlier joiner');
    assert.ok(has({ reportsToId: mgr.id, joiningFrom: '2024-01-01', joiningTo: '2024-12-31' }, a.id));
    assert.ok(!has({ joiningTo: '2023-12-31' }, a.id), 'joining-to excludes later joiner');
    assert.ok(has({ joiningTo: '2023-12-31' }, peopleService.list(db, { joiningTo: '2023-12-31' }).rows[0].id));
    // department still works alongside the new filters
    assert.ok(has({ departmentId: dept.id, maritalStatus: 'Married', joiningFrom: '2024-01-01' }, a.id));
    // created_at is now exposed for the "recently added" metric
    assert.ok('created_at' in peopleService.get(db, a.id));
  });
});

describe('shape system: one geometry everywhere', () => {
  test('design tokens standardize radius, control height and padding', () => {
    const css = pub('styles.css');
    for (const s of ['--radius: 8px', '--radius-sm: 6px', '--radius-lg: 10px', '--row: 36px', '--pad: 12px']) {
      assert.ok(css.includes(s), `token ${s} present`);
    }
    assert.ok(!css.includes('--radius: 14px'), 'oversized panel radius removed');
    assert.ok(!css.includes('border-radius: 18px'), 'oversized dialog radius removed');
    assert.ok(css.includes('border-radius: var(--radius-sm)'), 'controls use the small-radius token');
    assert.ok(css.includes('height: var(--row)'), 'controls share the standard height token');
  });
});

describe('leave type form: create path cannot regress to a silent dead button', () => {
  test('form normalizes the null passed by the create action', () => {
    const leave = pub('pages-leave.js');
    assert.ok(leave.includes('x = x ?? {}'), 'form() guards against null (defaults only cover undefined)');
    assert.ok(leave.includes('form(x ?? {})'), 'create action passes a safe value into the form');
    assert.ok(leave.includes('x?.employee_ids'), 'scope reader is null-safe');
  });
});

describe('employees experience: enterprise UI wiring', () => {
  test('page has metrics, filter chips, identity cells and a locked-column table', () => {
    const page = pub('pages-people.js');
    for (const s of ['metrics', 'fchip', 'avatarOf(e)', 'data-tt-nosearch', 'emp-table', 'data-lock', 'noMatchingEmployees', 'advancedFilters']) {
      assert.ok(page.includes(s), `pages-people.js contains ${s}`);
    }
    assert.ok(page.includes("ic('user-plus')"), 'add-employee action uses the user-plus icon');
    assert.ok(page.includes('confirmDiscard'), 'employee form guards unsaved changes');
    assert.ok(page.includes('personalInfo') && page.includes('employmentInfo'), 'form is grouped into sections');
    assert.ok(page.includes('prof-head'), 'profile has the enterprise header');
  });

  test('table column panel supports show-all/reset and locked columns', () => {
    const tables = pub('tables.js');
    for (const s of ['tt-colmenu-foot', "data-colact", 'lockedCols', 'showAllColumns', 'defaultColumns']) {
      assert.ok(tables.includes(s), `tables.js contains ${s}`);
    }
    const core = pub('core.js');
    assert.ok(core.includes('confirmDiscard'), 'core modal supports the discard guard');
    assert.ok(core.includes('page-desc'), 'page header supports a description line');
  });

  test('stylesheet carries the enterprise tokens, metrics and mobile cards', () => {
    const css = pub('styles.css');
    for (const s of ['#172033', '#5b6679', '#f7f8fa', '.metrics', '.fchip', '.avatar', '.emp-table td::before', '.skl-card', '.prof-head']) {
      assert.ok(css.includes(s), `styles.css contains ${s}`);
    }
  });
});

describe('column-visibility panel: fixed three-column row grid', () => {
  test('panel geometry follows the token spec', () => {
    const css = pub('styles.css');
    for (const s of [
      'width: 240px',
      'grid-template-columns: 20px minmax(0, 1fr) 16px',
      'height: 36px; padding: 0 10px',
      'width: 16px; height: 16px;',
      'min-height: 44px',
      'tt-cols.up',
    ]) assert.ok(css.includes(s), `styles.css contains ${s}`);
  });

  test('panel markup uses fixed grid rows with locked identity columns', () => {
    const tables = pub('tables.js');
    for (const s of ['tt-colrow', 'tt-colname', 'tt-collock', 'columnRequired', "classList.toggle('up'"]) {
      assert.ok(tables.includes(s), `tables.js contains ${s}`);
    }
  });

  test('employees table keeps the specified column order with ID and Name locked', () => {
    const page = pub('pages-people.js');
    const at = page.indexOf('emp-table');
    const thBlock = page.slice(at, at + 700);
    const keys = ['employeeId', 'designation', 'name', 'department', 'status', 'maritalStatus', 'joiningDate', 'branch', 'contactInfo'];
    const idx = keys.map((k) => thBlock.indexOf(`t('${k}')`));
    assert.ok(idx.every((v) => v >= 0), 'all nine headers present');
    assert.ok(idx.every((v, i) => i === 0 || idx[i - 1] < v), 'columns in the specified order');
    assert.equal((thBlock.match(/data-lock/g) || []).length, 2, 'exactly Employee ID and Name are locked');
  });
});

describe('full name is derived, not entered', () => {
  test('Arabic full name auto-populates from parts; explicit Arabic survives edits', () => {
    const { db, emp } = setup();
    const a = emp({ firstName: 'Sara', middleName: 'Ali', lastName: 'Khalil' });
    assert.equal(peopleService.get(db, a.id).full_name_ar, 'Sara Ali Khalil', 'derived from title/first/middle/last when omitted');
    const b = emp({ firstName: 'Ahmed', lastName: 'Ali', fullNameAr: 'أحمد علي' });
    assert.equal(peopleService.get(db, b.id).full_name_ar, 'أحمد علي', 'explicit Arabic-script name preserved');

    // Edit without fullNameAr (the form no longer sends it) must not clobber the stored Arabic name.
    peopleService.update(db, b.id, { firstName: 'Ahmed', lastName: 'Ali', joiningDate: '2025-01-01' });
    assert.equal(peopleService.get(db, b.id).full_name_ar, 'أحمد علي');

    // …while an auto-derived name follows renamed parts.
    peopleService.update(db, a.id, { firstName: 'Sara', middleName: 'Ali', lastName: 'Nasser', joiningDate: '2025-01-01' });
    assert.equal(peopleService.get(db, a.id).full_name_ar, 'Sara Ali Nasser');
  });

  test('D14: the form offers an RTL Arabic-name override, prefilled; profile keeps the derived fallback', () => {
    const page = pub('pages-people.js');
    assert.ok(page.includes('name="fullNameAr" dir="rtl"'), 'RTL Arabic full-name field present');
    assert.ok(page.includes('e.full_name_ar ?? '), 'field prefilled with the stored Arabic name');
    assert.ok(page.includes("delete body.fullNameAr"), 'empty field omits the value so the derived name applies');
    assert.ok(page.includes('e.full_name_ar || e.full_name'), 'profile falls back to the derived name');
  });
});
