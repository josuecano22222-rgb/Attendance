import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';

const pub = (name) => readFileSync(new URL(`../public/${name}`, import.meta.url), 'utf8');

describe('iconography: primary icon + functional SVG icon system', () => {
  test('primary application icon ships for desktop (build) and web (public/favicon)', () => {
    assert.ok(existsSync(new URL('../build/icon.png', import.meta.url)), 'build/icon.png exists');
    assert.ok(existsSync(new URL('../public/icon.png', import.meta.url)), 'public/icon.png exists');
    const html = pub('index.html');
    assert.ok(html.includes('href="/icon.png"'), 'favicon points at the primary icon');
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
    assert.equal(pkg.build.linux.icon, 'build/icon.png');
    assert.equal(pkg.build.mac.icon, 'build/icon.png');
  });

  test('SVG sprite defines the full navigation and action icon set', () => {
    const icons = pub('icons.js');
    const names = [
      'dashboard', 'clipboard', 'calendar-check', 'clock-check', 'calendar-grid',
      'inbox', 'file-plus', 'book', 'layers', 'shield', 'tag', 'ban',
      'users', 'building', 'pin', 'briefcase', 'sliders',
      'search', 'bell', 'globe', 'moon', 'sun', 'panel',
      'plus', 'pencil', 'trash', 'eye', 'download', 'x', 'check', 'send',
    ];
    for (const n of names) assert.ok(icons.includes(`'${n}':`) || icons.includes(`"${n}":`) || icons.includes(`${n}:`), `icon "${n}" defined`);
    assert.ok(icons.includes('export const ic'), 'ic() helper exported');
    assert.ok(icons.includes('mountIcons'), 'tooltip/sprite mounter exported');
  });

  test('sidebar navigation is icon-first with hover labels; no legacy glyphs', () => {
    const app = pub('app.js');
    for (const g of ['◧', '▦', '◷', '▤', '✉', '☺', '⌂', '⚑', '★', '🔔', '☰']) {
      assert.ok(!app.includes(g), `legacy glyph ${g} removed from app.js`);
    }
    assert.ok(app.includes('data-tip-pos="side"'), 'nav items carry side tooltips');
    assert.ok(app.includes('data-tip="${esc(t(\'notifications\'))}"'), 'topbar uses tooltips');
    assert.ok(app.includes('/icon.png'), 'brand uses the primary icon');
    assert.ok(app.includes("localStorage.getItem('att.side')"), 'rail preference persisted');
  });

  test('table chrome and page actions are icon-only with tooltips', () => {
    const tables = pub('tables.js');
    for (const glyph of ['⇩']) assert.ok(!tables.includes(glyph), `glyph ${glyph} removed from tables.js`);
    for (const icon of ["ic('eye')", "ic('pencil')", "ic('trash')", "ic('download')", "ic('columns')"]) {
      assert.ok(tables.includes(icon), `tables.js uses ${icon}`);
    }
    assert.ok(tables.includes("x.dataset.tt === 'edit'"), 'edit detection uses data-tt, not button text');
    const core = pub('core.js');
    assert.ok(core.includes("ic('download')"), 'exportLink renders the download icon');
    assert.ok(core.includes("ic('x')"), 'modal close renders the x icon');
  });

  test('tooltip styling and rail dividers exist in the stylesheet', () => {
    const css = pub('styles.css');
    assert.ok(css.includes('#tooltip'), 'tooltip element styled');
    assert.ok(css.includes('.collapsed .nav-label'), 'rail group dividers styled');
    assert.ok(css.includes('aria-current="page"]::before'), 'active nav indicator styled');
    assert.ok(css.includes('.btn.icon-only'), 'icon-only buttons styled');
  });
});
