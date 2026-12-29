// Presentation for the ten attendance codes. Names, colours and rules come from the server (S.meta.statuses);
// this file only adds the visual mark (glyph) and the bilingual badge and legend markup.
import { S, esc } from './core.js';

const GLYPH = {
  P: '✓', L: '◷', A: '✕', FP: '⌂', HA: '◐', HP: '◑', LV: '✈', S: '✚', TA: '➚', TC: '✎',
};

export const catalogue = () => S.meta?.statuses ?? [];
export const attInfo = (code) => catalogue().find((s) => s.code === code) ?? null;
export const isAttCode = (code) => !!attInfo(code);

/** Bilingual name for selects and tooltips, e.g. "P · Present · حاضر". */
export const attLabel = (code) => {
  const s = attInfo(code);
  return s ? `${s.code} · ${s.en} · ${s.ar}` : String(code ?? '');
};

/** The coloured badge used in tables: monogram seal, code, English and Arabic name side by side. */
export const attBadge = (code, { compact = false } = {}) => {
  const s = attInfo(code);
  if (!s) return esc(code);
  const glyph = GLYPH[s.code] ?? s.code;
  return `<span class="sbadge${compact ? ' compact' : ''}" style="--c:${esc(s.color)}" title="${esc(s.hint)}">
    <span class="seal" aria-hidden="true"><b>${esc(glyph)}</b></span>
    <span class="code">${esc(s.code)}</span>
    <span class="names"><span class="en">${esc(s.en)}</span><span class="ar" lang="ar" dir="rtl">${esc(s.ar)}</span></span>
  </span>`;
};

/** Options for a select of attendance codes. */
export const attOptions = (codes, selected) =>
  codes.map((c) => `<option value="${esc(c)}"${c === selected ? ' selected' : ''}>${esc(attLabel(c))}</option>`).join('');

/** Full legend: one card per code with both names and what it means. */
export const attLegend = (codes = catalogue().map((s) => s.code)) => `
  <div class="status-legend" role="list">
    ${codes.map((c) => {
      const s = attInfo(c);
      if (!s) return '';
      return `<div class="lg-card" role="listitem" style="--c:${esc(s.color)}">
        <span class="seal" aria-hidden="true"><b>${esc(GLYPH[s.code] ?? s.code)}</b></span>
        <div class="lg-text">
          <div class="lg-head"><span class="code">${esc(s.code)}</span> <span class="en">${esc(s.en)}</span></div>
          <div class="ar" lang="ar" dir="rtl">${esc(s.ar)}</div>
          <div class="hint">${esc(s.hint)}</div>
        </div></div>`;
    }).join('')}
  </div>`;
