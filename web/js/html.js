// One tagged-template helper for every piece of markup on the page.
// Every interpolated value is escaped unless it is itself the result of html`` (or trusted() for
// static constants written in this code base). Data never reaches innerHTML any other way.

const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;', '`': '&#96;' };

class SafeHtml {
  constructor(s) {
    this.s = s;
  }
  toString() {
    return this.s;
  }
}

export function esc(v) {
  return String(v).replace(/[&<>"'`]/g, (c) => ESC[c]);
}

function part(v) {
  if (v === null || v === undefined || v === false || v === true) return '';
  if (v instanceof SafeHtml) return v.s;
  if (Array.isArray(v)) return v.map(part).join('');
  return esc(v);
}

export function html(strings, ...values) {
  let out = strings[0];
  for (let i = 0; i < values.length; i++) out += part(values[i]) + strings[i + 1];
  return new SafeHtml(out);
}

// Only for constant markup that lives in this code (icons, logo). Never pass data here.
export function trusted(s) {
  return new SafeHtml(s);
}

export function mount(el, safe) {
  if (!(safe instanceof SafeHtml)) throw new TypeError('mount() only accepts html`` results');
  el.innerHTML = safe.s;
}

// Colours and URLs end up inside attributes; escaping alone does not stop CSS or javascript: tricks.
export function cssColor(c, fallback = 'var(--line2)') {
  const s = String(c || '');
  if (/^#[0-9a-f]{3,8}$/i.test(s)) return s;
  if (/^var\(--[a-z0-9-]+\)$/i.test(s)) return s;
  return fallback;
}

export function safeUrl(u) {
  const s = String(u || '').trim();
  if (!s) return '';
  if (s.startsWith('#') || s.startsWith('/')) return s;
  try {
    const p = new URL(s);
    if (['http:', 'https:', 'claude:'].includes(p.protocol)) return p.href;
  } catch (e) {
    /* fall through */
  }
  return '';
}

export function pct(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(100, Math.round(n * 100)));
}
