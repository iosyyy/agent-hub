// Danmaku band: only events with major=true, one capsule at least every 3 s, toggle kept locally.
import { state, pref, setPref, issueById, projectById } from './store.js';

const MIN_GAP_MS = 3000;
const FIRST_LOAD_WINDOW_S = 30 * 60;
const SCRIPT_PATHS = ['/vendor/danmaku.dom.min.js', new URL('../../src/vendor/danmaku.dom.min.js', import.meta.url).href];

export const band = document.createElement('div');
band.className = 'dm';
band.setAttribute('aria-label', 'Ticker of major progress');
band.setAttribute('role', 'marquee');

let dm = null;
let on = pref('danmaku', true);
let queue = [];
let seen = null;
let lastEmit = 0;
let lastEl = null;

function loadScript(i = 0) {
  if (window.Danmaku || i >= SCRIPT_PATHS.length) return Promise.resolve(!!window.Danmaku);
  return new Promise((resolve) => {
    const s = document.createElement('script');
    s.src = SCRIPT_PATHS[i];
    s.onload = () => resolve(true);
    s.onerror = () => {
      s.remove();
      resolve(loadScript(i + 1));
    };
    document.head.appendChild(s);
  });
}

const COLOR = { ci_red: 'var(--red)', fail: 'var(--red)', attention: 'var(--yellow)', review: 'var(--blue)' };

function capsule(e) {
  // Built with DOM APIs and textContent: event text never becomes markup.
  const m = /^issue:(.+)$/.exec(e.ref || '');
  const i = m ? issueById(m[1]) : null;
  const p = i ? projectById(i.project_id) : null;
  const el = document.createElement('span');
  el.className = 'cap';
  el.style.borderLeftColor = COLOR[e.kind] || 'var(--green)';
  const b = document.createElement('b');
  b.textContent = (p && (p.key || p.title)) || (i && i.key) || 'Agent Hub';
  el.append(b, document.createTextNode(' ' + String(e.text || '').slice(0, 80)));
  return el;
}

export function feed() {
  const evs = (state.board ? state.board.events : []).filter((e) => e && e.major);
  const nowS = state.board ? state.board.now : Date.now() / 1000;
  if (seen === null) {
    seen = new Set(evs.map((e) => e.id));
    queue = evs.filter((e) => nowS - (e.ts || 0) <= FIRST_LOAD_WINDOW_S).sort((a, b) => a.ts - b.ts);
    return;
  }
  for (const e of evs.sort((a, b) => a.ts - b.ts)) {
    if (seen.has(e.id)) continue;
    seen.add(e.id);
    queue.push(e);
  }
  if (queue.length > 20) queue = queue.slice(-20);
}

function tick() {
  if (!dm || !on || document.hidden || !queue.length || !band.isConnected) return;
  if (Date.now() - lastEmit < MIN_GAP_MS) return;
  // One lane: wait until the previous capsule has fully entered, so two never stack or overlap.
  const stage = band.firstElementChild || band;
  if (lastEl && lastEl.isConnected && lastEl.getBoundingClientRect().right > stage.getBoundingClientRect().right - 40) return;
  const e = queue.shift();
  lastEmit = Date.now();
  dm.emit({
    text: String(e.text || ''),
    render: () => {
      lastEl = capsule(e);
      return lastEl;
    },
  });
}

export function attach(slot) {
  if (!slot) return;
  slot.replaceWith(band);
  band.hidden = !on;
  if (dm) dm.resize();
}

export function isOn() {
  return on;
}

export function toggle() {
  on = !on;
  setPref('danmaku', on);
  band.hidden = !on;
  if (dm) {
    if (on) {
      dm.show();
      dm.resize();
    } else dm.hide();
  }
  return on;
}

export async function init() {
  const ok = await loadScript();
  if (!ok) return;
  dm = new window.Danmaku({ container: band, engine: 'dom', speed: 70 });
  addEventListener('resize', () => dm && dm.resize());
  setInterval(tick, 500);
}
