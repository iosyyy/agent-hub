#!/usr/bin/env node
// Generates src/tokens/material3.css: Material Design 3 colour roles from the board-v2 palette (light and dark; since
// 2026-12-20, before that from the logo green), plus the M3 type scale, shape, elevation and state-layer tokens.
// @material/material-color-utilities supplies the tonal palettes of the fixed roles. The output is checked in;
// `--check` exits 1 when it is stale (CI runs it through `pnpm check`).
import { readFileSync, writeFileSync } from 'node:fs';
import { register } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// @material/material-color-utilities 0.4.0 ships a few extensionless relative imports
// ('../dynamiccolor/dynamic_scheme') that Node's ESM resolver rejects. Add '.js' for those, only inside that package.
register(
  'data:text/javascript,' +
    encodeURIComponent(
      'export async function resolve(s, c, next) {' +
        "  if (/^\\.\\.?\\//.test(s) && !/\\.[cm]?js$/.test(s) && String(c.parentURL).includes('material-color-utilities')) s += '.js';" +
        '  return next(s, c);' +
        '}',
    ),
);
const { argbFromHex, hexFromArgb, TonalPalette } = await import('@material/material-color-utilities');

// The colours are board-v2's: read from the board-v2 skin's two palette rules, so a
// change there reaches the material3 skin on the next `pnpm tokens` (and `--check` fails until then).
const here = dirname(fileURLToPath(import.meta.url));
const BOARD_V2 = join(here, '..', 'src', 'skins', 'board-v2.css');

/** board-v2's custom properties for one theme: { bg: '#1f1f21', col: …, blue: …, … }. */
export function boardPalette(css, theme) {
  const sel = theme === 'dark' ? ":root[data-skin='board-v2']{" : ":root[data-skin='board-v2'][data-theme='light']{";
  const at = css.indexOf(sel);
  if (at < 0) throw new Error(`board-v2.css: no ${sel}`);
  const body = css.slice(at + sel.length, css.indexOf('}', at));
  const out = {};
  for (const m of body.matchAll(/--([a-z0-9]+):#([0-9a-f]{6}|[0-9a-f]{3})\b/gi)) {
    const h = m[2].toLowerCase();
    out[m[1]] = '#' + (h.length === 3 ? [...h].map((c) => c + c).join('') : h);
  }
  for (const k of ['bg', 'col', 'card', 'cardh', 'line', 'line2', 'ink', 'head', 'sec', 'ter', 'blue', 'blueb', 'bluet', 'onblue', 'green', 'red', 'yellow', 'purple', 'orange', 'teal'])
    if (!out[k]) throw new Error(`board-v2.css (${theme}): --${k} missing`);
  return out;
}

const rgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
/** `a` over `b` at `t` (0..1), as #rrggbb. */
const mix = (a, b, t) =>
  '#' +
  rgb(a)
    .map((x, i) => Math.round(x * t + rgb(b)[i] * (1 - t)))
    .map((x) => x.toString(16).padStart(2, '0'))
    .join('');
const tone = (hex, t) => hexFromArgb(TonalPalette.fromInt(argbFromHex(hex)).tone(t));

// Accents the board-v2 palette has no slot for, from the brief of 2026-12-20: dark secondary #b8acf6 (light: the
// board's purple); tertiary = the board's green.
const SECONDARY = { dark: '#b8acf6', light: null };

/** Every M3 colour role (--md-sys-color-*) plus the board-v2 palette itself, for one theme. */
function scheme(p, isDark) {
  const other = isDark ? 'light' : 'dark';
  const fixed = (hex) => ({ fixed: tone(hex, 90), dim: tone(hex, 80), on: tone(hex, 10), onVar: tone(hex, 30) });
  const sec = SECONDARY[isDark ? 'dark' : 'light'] ?? p.purple;
  const ter = p.green;
  const [pf, sf, tf] = [fixed(p.blue), fixed(sec), fixed(ter)];
  const roles = {
    primary: p.blue,
    'on-primary': p.onblue,
    'primary-container': p.blueb,
    'on-primary-container': p.bluet,
    'inverse-primary': palettes[other].blue,
    'primary-fixed': pf.fixed,
    'primary-fixed-dim': pf.dim,
    'on-primary-fixed': pf.on,
    'on-primary-fixed-variant': pf.onVar,
    secondary: sec,
    'on-secondary': p.bg,
    // selected chips, nav items and segments are blue on the board today (.facet.on / .nav.on), so the M3
    // "selected" role keeps that blue; the secondary accent itself stays purple
    'secondary-container': p.blueb,
    'on-secondary-container': p.bluet,
    'secondary-fixed': sf.fixed,
    'secondary-fixed-dim': sf.dim,
    'on-secondary-fixed': sf.on,
    'on-secondary-fixed-variant': sf.onVar,
    tertiary: ter,
    'on-tertiary': p.bg,
    'tertiary-container': mix(ter, p.bg, 0.16),
    'on-tertiary-container': ter,
    'tertiary-fixed': tf.fixed,
    'tertiary-fixed-dim': tf.dim,
    'on-tertiary-fixed': tf.on,
    'on-tertiary-fixed-variant': tf.onVar,
    error: p.red,
    'on-error': '#ffffff',
    'error-container': mix(p.red, p.bg, 0.16),
    'on-error-container': p.red,
    background: p.bg,
    'on-background': p.ink,
    surface: p.bg,
    'surface-dim': isDark ? p.col : p.line,
    'surface-bright': isDark ? p.cardh : p.bg,
    'surface-container-lowest': isDark ? p.col : p.card,
    'surface-container-low': p.col,
    'surface-container': p.card,
    'surface-container-high': p.cardh,
    'surface-container-highest': mix(p.line2, p.cardh, 0.4),
    'on-surface': p.ink,
    'surface-variant': p.cardh,
    'on-surface-variant': p.sec,
    'inverse-surface': p.ink,
    'inverse-on-surface': p.bg,
    outline: p.line2,
    'outline-variant': p.line,
    shadow: '#000000',
    scrim: '#000000',
    'surface-tint': p.blue,
    // M3 custom colour (https://m3.material.io/styles/color/advanced/define-new-colors): the board's yellow
    // (Needs you / inferred), which the baseline roles have no slot for
    warning: p.yellow,
    'on-warning': p.bg,
    'warning-container': mix(p.yellow, p.bg, 0.16),
    'on-warning-container': p.yellow,
  };
  const lines = Object.entries(roles).map(([k, v]) => `  --md-sys-color-${k}: ${v};`);
  // the board-v2 names too, so code shared by both skins (card icons, rings, avatars) draws the same colours
  const board = Object.entries(p).map(([k, v]) => `  --${k}: ${v};`);
  return [...lines, '  /* board-v2 palette (same values) */', ...board].join('\n');
}

const css = readFileSync(BOARD_V2, 'utf8');
const palettes = { dark: boardPalette(css, 'dark'), light: boardPalette(css, 'light') };

// M3 type scale (https://m3.material.io/styles/typography/type-scale-tokens), Roboto with system fallbacks.
const TYPE = {
  'display-large': [57, 64, 400, -0.25],
  'display-medium': [45, 52, 400, 0],
  'display-small': [36, 44, 400, 0],
  'headline-large': [32, 40, 400, 0],
  'headline-medium': [28, 36, 400, 0],
  'headline-small': [24, 32, 400, 0],
  'title-large': [22, 28, 400, 0],
  'title-medium': [16, 24, 500, 0.15],
  'title-small': [14, 20, 500, 0.1],
  'body-large': [16, 24, 400, 0.5],
  'body-medium': [14, 20, 400, 0.25],
  'body-small': [12, 16, 400, 0.4],
  'label-large': [14, 20, 500, 0.1],
  'label-medium': [12, 16, 500, 0.5],
  'label-small': [11, 16, 500, 0.5],
};

function typescale() {
  const out = [];
  for (const [name, [size, line, weight, track]] of Object.entries(TYPE)) {
    const brand =
      name.startsWith('display') || name.startsWith('headline') || name === 'title-large';
    out.push(
      `  --md-sys-typescale-${name}-font: var(${brand ? '--md-ref-typeface-brand' : '--md-ref-typeface-plain'});`,
    );
    out.push(`  --md-sys-typescale-${name}-size: ${size}px;`);
    out.push(`  --md-sys-typescale-${name}-line-height: ${line}px;`);
    out.push(`  --md-sys-typescale-${name}-weight: ${weight};`);
    out.push(`  --md-sys-typescale-${name}-tracking: ${track}px;`);
  }
  return out.join('\n');
}

export function render() {
  return `/* GENERATED by packages/ui/scripts/generate-m3-tokens.mjs — do not edit by hand.
   Material Design 3 tokens for the material3 skin. Colours: the board-v2 palette (src/skins/board-v2.css), mapped to
   the M3 roles (surface = page, surface-container-low = columns, surface-container = cards, primary = blue). Light is
   the default; dark applies with data-theme="dark", or with the
   system setting when no data-theme is set. Regenerate with \`pnpm tokens\`. */

:root[data-skin='material3'] {
  color-scheme: light;
${scheme(palettes.light, false)}
}

:root[data-skin='material3'][data-theme='dark'] {
  color-scheme: dark;
${scheme(palettes.dark, true)}
}

@media (prefers-color-scheme: dark) {
  :root[data-skin='material3']:not([data-theme]) {
    color-scheme: dark;
${scheme(palettes.dark, true).replace(/^ {2}/gm, '    ')}
  }
}

:root[data-skin='material3'] {
  /* typefaces: Roboto when installed, else the system UI font (no font download) */
  --md-ref-typeface-brand: Roboto, -apple-system, BlinkMacSystemFont, 'PingFang SC', 'Segoe UI', system-ui, sans-serif;
  --md-ref-typeface-plain: Roboto, -apple-system, BlinkMacSystemFont, 'PingFang SC', 'Segoe UI', system-ui, sans-serif;
${typescale()}

  /* shape */
  --md-sys-shape-corner-none: 0px;
  --md-sys-shape-corner-extra-small: 4px;
  --md-sys-shape-corner-small: 8px;
  --md-sys-shape-corner-medium: 12px;
  --md-sys-shape-corner-large: 16px;
  --md-sys-shape-corner-extra-large: 28px;
  --md-sys-shape-corner-full: 9999px;

  /* elevation (shadow part; tonal part comes from the surface-container roles) */
  --md-sys-elevation-level0: none;
  --md-sys-elevation-level1: 0 1px 2px rgb(0 0 0 / 0.3), 0 1px 3px 1px rgb(0 0 0 / 0.15);
  --md-sys-elevation-level2: 0 1px 2px rgb(0 0 0 / 0.3), 0 2px 6px 2px rgb(0 0 0 / 0.15);
  --md-sys-elevation-level3: 0 1px 3px rgb(0 0 0 / 0.3), 0 4px 8px 3px rgb(0 0 0 / 0.15);

  /* state layers */
  --md-sys-state-hover-state-layer-opacity: 0.08;
  --md-sys-state-focus-state-layer-opacity: 0.1;
  --md-sys-state-pressed-state-layer-opacity: 0.1;
  --md-sys-state-dragged-state-layer-opacity: 0.16;
}
`;
}

const target = join(here, '..', 'src', 'tokens', 'material3.css');

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const css = render();
  if (process.argv.includes('--check')) {
    let cur = '';
    try {
      cur = readFileSync(target, 'utf8');
    } catch {
      /* missing counts as stale */
    }
    if (cur !== css) {
      console.error('material3.css is stale: run `pnpm tokens`');
      process.exit(1);
    }
    console.log('material3.css is up to date');
  } else {
    writeFileSync(target, css);
    console.log(`wrote ${target}`);
  }
}
