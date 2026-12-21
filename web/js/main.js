import { mount } from './html.js';
import { LOGO } from './util.js';
import {
  state, onChange, startPolling, parseRoute, go, setFilters, refresh, pref, setPref, issueById, filtered, issues, canWrite,
} from './store.js';
import { boardView } from './views/board.js';
import { projectView } from './views/project.js';
import { docView, inboxView, prsView } from './views/pages.js';
import { sidebar } from './views/sidebar.js';
import { pal, paletteView, paletteList, bellView } from './views/overlays.js';
import { projectFormView } from './views/forms.js';
import { api } from './api.js';
import {
  initControls, handleClick, handleInput, handleChange, handleKey, setupDrag, openNewTask, pruneLogs,
} from './controls.js';
import * as dmk from './danmaku.js';
import { applyTheme, cycleTheme, themeLabel } from './theme.js';

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const main = $('#main');
const side = $('#side');
const ovPal = $('#ov-pal');
const ovNew = $('#ov-new');
const ovDlg = $('#ov-dlg');
const ovPop = $('#ov-pop');
const bell = $('#ov-bell');
const themeBtn = $('#themebtn');
const dmBtn = $('#dmbtn');

mount($('#brandlogo'), LOGO);

// ---- render ------------------------------------------------------------------------------------
const VIEWS = { board: boardView, project: projectView, doc: docView, inbox: inboxView, prs: prsView };

function keepState(fn) {
  const a = document.activeElement;
  const keep = a && a.dataset ? a.dataset.keep : '';
  const sel = keep && 'selectionStart' in a ? [a.selectionStart, a.selectionEnd] : null;
  const focusIssue = a && a.dataset ? a.dataset.issue : '';
  const scroll = {};
  for (const el of $$('[data-scroll]')) scroll[el.dataset.scroll] = [el.scrollTop, el.scrollLeft];
  const panelEl = $('.panel', main);
  const panelTop = panelEl ? panelEl.scrollTop : 0;
  fn();
  for (const el of $$('[data-scroll]')) {
    const s = scroll[el.dataset.scroll];
    if (s) [el.scrollTop, el.scrollLeft] = s;
  }
  const p2 = $('.panel', main);
  if (p2) p2.scrollTop = panelTop;
  if (keep) {
    const el = $(`[data-keep="${keep}"]`);
    if (el) {
      el.focus();
      if (sel && el.setSelectionRange) el.setSelectionRange(sel[0], sel[1]);
    }
  } else if (focusIssue) {
    const el = $(`[data-issue="${CSS.escape(focusIssue)}"]`, main);
    if (el) el.focus({ preventScroll: true });
  }
}

let lastRoute = '';
let composing = false;
let pending = false;
function render() {
  // Hold data refreshes while a card is dragged or an IME is composing; render once it ends.
  if (state.dragging || composing) {
    pending = true;
    return;
  }
  pending = false;
  keepState(() => {
    const view = VIEWS[state.route.name] || boardView;
    const oldFrame = $('.frame[data-mounted]', main);
    mount(main, view());
    // Keep a loaded doc iframe across the 5 s data refresh instead of reloading it.
    const newFrame = $('.frame[data-frame-src]', main);
    if (oldFrame && newFrame && oldFrame.dataset.frameSrc === newFrame.dataset.frameSrc) newFrame.replaceWith(oldFrame);
    mount(side, sidebar());
    dmk.attach($('[data-slot="dm"]', main));
  });
  const key = state.route.name + '/' + state.route.id + '/' + state.route.tab;
  if (key !== lastRoute) {
    lastRoute = key;
    const p = $('.panel', main);
    if (p) p.scrollTop = 0;
  }
  mountFrames();
  pruneLogs();
  renderBell();
  if (ovPal.classList.contains('on')) renderPalList();
  document.title = titleFor();
}

// Doc iframes: probe the content port first so a stopped 18801 shows a sentence, not a broken frame.
function mountFrames() {
  for (const box of $$('.frame[data-frame-src]', main)) {
    const src = box.dataset.frameSrc;
    if (!src || box.dataset.mounted) continue;
    box.dataset.mounted = '1';
    fetch(src, { mode: 'no-cors', cache: 'no-store' })
      .then(() => {
        if (!box.isConnected) return;
        const f = document.createElement('iframe');
        f.title = box.dataset.frameTitle || 'Doc';
        f.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-popups');
        f.referrerPolicy = 'no-referrer';
        f.src = src;
        box.appendChild(f);
      })
      .catch(() => {
        const note = $('.frame-note', box);
        if (note) note.textContent = 'Cannot open this doc: the content port (18801) is not running, or the doc was deleted.';
      });
  }
}

function titleFor() {
  const r = state.route;
  if (r.name === 'board' && r.id) {
    const i = issueById(r.id);
    if (i) return `${i.title} · Agent Hub`;
  }
  return { board: 'Board', project: 'Requirement', doc: 'Doc', inbox: 'Unsorted', prs: 'PRs and CI' }[r.name] + ' · Agent Hub';
}

// ---- bell ----------------------------------------------------------------------------------------
function readIds() {
  return new Set(pref('read-events', []));
}
function isUnread(e) {
  return !e.seen && !readIds().has(e.id);
}
function renderBell() {
  const evs = (state.board ? state.board.events : []).slice().sort((a, b) => b.ts - a.ts);
  const n = evs.filter(isUnread).length;
  const badge = $('#bellbadge');
  badge.textContent = n > 99 ? '99+' : String(n);
  badge.hidden = n === 0;
  $('#bellbtn').setAttribute('aria-label', n ? `Notifications, ${n} unread` : 'Notifications');
  if (bell.classList.contains('on')) mount(bell, bellView(evs, isUnread, { theme: themeLabel(), danmaku: dmk.isOn() }));
}
function markRead(ids) {
  const s = readIds();
  ids.forEach((id) => s.add(id));
  // localStorage stays the fallback (fixture mode, or the service is down); the service keeps it across browsers.
  setPref('read-events', [...s].slice(-500));
  const evs = state.board ? state.board.events : [];
  const unseen = evs.filter((e) => ids.includes(e.id) && !e.seen).map((e) => e.id);
  evs.forEach((e) => ids.includes(e.id) && (e.seen = true));
  renderBell();
  if (canWrite() && unseen.length) api('POST', '/api/v2/events/seen', { ids: unseen }).catch(() => {});
}

// ---- overlays ------------------------------------------------------------------------------------
let lastFocus = null;
function openOverlay(which, opts = {}) {
  closeOverlays(false);
  lastFocus = document.activeElement;
  if (which === 'pal') {
    pal.q = opts.q || '';
    pal.sel = 0;
    pal.remote = [];
    mount(ovPal, paletteView());
    ovPal.classList.add('on');
    $('input', ovPal).focus();
  } else if (which === 'new' || which === 'dlg') {
    const box = which === 'new' ? ovNew : ovDlg;
    mount(box, opts.view);
    box.classList.add('on');
    const f = (opts.focus && $(opts.focus, box)) || $('input:not([disabled]), textarea, .opt.on', box);
    if (f) f.focus();
  } else if (which === 'pop') {
    mount(ovPop, opts.view);
    ovPop.classList.add('on');
    placePop(opts.anchor);
    const f = $('.pop-q', ovPop) || $('.it', ovPop);
    if (f) f.focus();
  } else if (which === 'bell') {
    bell.classList.add('on');
    renderBell();
    $('#bellbtn').setAttribute('aria-expanded', 'true');
  }
}
function placePop(anchor) {
  ovPop.style.left = '';
  ovPop.style.top = '';
  if (innerWidth <= 760 || !anchor) return;
  const r = anchor.getBoundingClientRect();
  const w = ovPop.offsetWidth;
  const h = ovPop.offsetHeight;
  const left = Math.max(8, Math.min(r.left, innerWidth - w - 8));
  const below = r.bottom + 4;
  const top = below + h > innerHeight - 8 ? Math.max(8, r.top - h - 4) : below;
  ovPop.style.left = left + 'px';
  ovPop.style.top = top + 'px';
}
function closeOverlays(restore = true) {
  const was = $$('.ov.on, .bell.on, .pop.on').length > 0;
  $$('.ov, .bell, .pop').forEach((x) => x.classList.remove('on'));
  $('#bellbtn').setAttribute('aria-expanded', 'false');
  if (restore && was && lastFocus && lastFocus.isConnected) lastFocus.focus();
  return was;
}
const anyOverlay = () => $$('.ov.on, .bell.on, .pop.on').length > 0;
initControls({ openOverlay, closeOverlays, mountList: mount });

function renderPalList() {
  mount($('.pal-list', ovPal), paletteList());
  const on = $('.it.on', ovPal);
  if (on) on.scrollIntoView({ block: 'nearest' });
}

let searchTimer = 0;
let searchSeq = 0;
function remoteSearch() {
  clearTimeout(searchTimer);
  const q = pal.q.trim();
  if (!q || state.fixture) {
    pal.remote = [];
    return;
  }
  searchTimer = setTimeout(async () => {
    const seq = ++searchSeq;
    try {
      const r = await fetch('/api/v2/search?q=' + encodeURIComponent(q), { cache: 'no-store' });
      if (!r.ok) return;
      const j = await r.json();
      if (seq !== searchSeq || !ovPal.classList.contains('on')) return;
      pal.remote = Array.isArray(j.results) ? j.results : [];
      renderPalList();
    } catch (e) {
      /* offline: local results only */
    }
  }, 150);
}

function runPal(n) {
  const x = pal.items[n];
  if (!x) return;
  if (x.kind === 'action' && x.id === 'new') return void openNewTask(pal.q.trim());
  if (x.kind === 'action' && x.id === 'new-project') {
    openOverlay('dlg', { view: projectFormView('', pal.q.trim()), focus: '#pt' });
    return;
  }
  closeOverlays(false);
  if (x.ext) window.open(x.href, '_blank', 'noopener');
  else if (x.href) go(x.href);
}

ovPal.addEventListener('input', (e) => {
  if (e.target.matches('input')) {
    pal.q = e.target.value;
    pal.sel = 0;
    renderPalList();
    remoteSearch();
  }
});
ovPal.addEventListener('keydown', (e) => {
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    const n = pal.items.length;
    if (!n) return;
    pal.sel = (pal.sel + (e.key === 'ArrowDown' ? 1 : -1) + n) % n;
    renderPalList();
  } else if (e.key === 'Enter') {
    e.preventDefault();
    runPal(pal.sel);
  }
});

// ---- clicks --------------------------------------------------------------------------------------
document.addEventListener('click', (e) => {
  const t = e.target;
  if (t.closest('button[disabled]')) return;
  if (t.classList && t.classList.contains('ov')) return void closeOverlays();
  if (ovPop.classList.contains('on') && !t.closest('#ov-pop')) {
    closeOverlays(false);
    if (!t.closest('[data-act^="pop-"]')) return;
  }
  if (handleClick(e)) return;
  const palIt = t.closest('[data-pal]');
  if (palIt) return void runPal(Number(palIt.dataset.pal));
  const act = t.closest('[data-act]');
  if (act) {
    const a = act.dataset.act;
    if (a === 'mine') return void setFilters({ mine: !state.filters.mine });
    if (a === 'archived') return void setFilters({ archived: !state.filters.archived });
    if (a === 'older') return void setFilters({ older: !state.filters.older });
    if (a === 'new') return void openNewTask();
    if (a === 'pal') return void openOverlay('pal');
    if (a === 'bell') return void (bell.classList.contains('on') ? closeOverlays() : openOverlay('bell'));
    if (a === 'close-ov') return void closeOverlays();
    if (a === 'close-panel') return void closePanel();
    if (a === 'theme') {
      cycleTheme(themeBtn);
      return void renderBell();
    }
    if (a === 'danmaku') {
      syncDmBtn(dmk.toggle());
      return void renderBell();
    }
    if (a === 'older-proj') {
      state.olderOpen = !state.olderOpen;
      return void refresh();
    }
    if (a === 'read-all') return void markRead((state.board ? state.board.events : []).map((x) => x.id));
    if (a === 'all' || a === 'mine-nav') {
      e.preventDefault();
      setFilters({ mine: a === 'mine-nav' });
      go('#/');
      return;
    }
  }
  const ev = t.closest('[data-ev]');
  if (ev) {
    const id = Number(ev.dataset.ev);
    markRead([id]);
    const evObj = (state.board ? state.board.events : []).find((x) => x.id === id);
    const m = evObj && /^issue:(.+)$/.exec(evObj.ref || '');
    closeOverlays(false);
    if (m) go('#/i/' + encodeURIComponent(m[1]));
    return;
  }
  const repo = t.closest('[data-repo]');
  if (repo) return void setFilters({ repo: repo.dataset.repo });
  const opt = t.closest('.opt');
  if (opt) return void pickOpt(opt);
  const c = t.closest('[data-issue]');
  if (c) {
    state.focusId = c.dataset.issue;
    go('#/i/' + encodeURIComponent(c.dataset.issue));
    return;
  }
  if (bell.classList.contains('on') && !t.closest('#ov-bell') && !t.closest('#bellbtn')) closeOverlays(false);
});

function pickOpt(opt) {
  const opts = $$('.opt', opt.parentElement);
  opts.forEach((x) => {
    x.classList.toggle('on', x === opt);
    x.setAttribute('aria-checked', String(x === opt));
  });
  // Only the new-task dialog dims budget / mode while "Just create the task, do not dispatch yet" is picked (as drawn).
  const form = opt.closest('form');
  const run = form && form.dataset.form === 'new' && $('.runopts', form);
  if (run) run.style.opacity = opt.dataset.who === 'todo' ? 0.5 : 1;
}

document.addEventListener('input', (e) => {
  if (handleInput(e)) return;
  if (e.target.matches('.bsearch')) setFilters({ q: e.target.value });
});
document.addEventListener('change', (e) => handleChange(e));
document.addEventListener('compositionstart', () => (composing = true));
document.addEventListener('compositionend', () => {
  composing = false;
  if (pending) render();
});
document.addEventListener('submit', (e) => e.preventDefault());

function closePanel() {
  if (state.route.name === 'board' && state.route.id) go('#/');
}

function syncDmBtn(on) {
  dmBtn.title = `Ticker: ${on ? 'on' : 'off'} (click to switch)`;
  dmBtn.setAttribute('aria-label', dmBtn.title);
  dmBtn.setAttribute('aria-pressed', String(on));
  dmBtn.classList.toggle('dim', !on);
}

// ---- keyboard ------------------------------------------------------------------------------------
let gAt = 0;
function visibleCards() {
  return $$('.card[data-issue]', main);
}
function moveFocus(d) {
  const cards = visibleCards();
  if (!cards.length) return;
  let i = cards.findIndex((c) => c.dataset.issue === state.focusId);
  i = i < 0 ? (d > 0 ? 0 : cards.length - 1) : Math.max(0, Math.min(cards.length - 1, i + d));
  state.focusId = cards[i].dataset.issue;
  cards.forEach((c) => c.classList.toggle('focus', c === cards[i]));
  cards[i].focus();
  cards[i].scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

addEventListener('keydown', (e) => {
  const k = e.key;
  if (e.isComposing) return;
  if (handleKey(e)) return;
  if ((e.metaKey || e.ctrlKey) && (k === 'k' || k === 'K')) {
    e.preventDefault();
    return void (ovPal.classList.contains('on') ? closeOverlays() : openOverlay('pal'));
  }
  if (k === 'Escape') {
    if (closeOverlays()) return;
    if (document.activeElement && document.activeElement.matches('.bsearch')) return void document.activeElement.blur();
    return void closePanel();
  }
  if (anyOverlay()) {
    if (k === 'Enter' && document.activeElement && document.activeElement.classList.contains('opt')) pickOpt(document.activeElement);
    return;
  }
  const tag = (e.target && e.target.tagName) || '';
  if (/^(INPUT|TEXTAREA|SELECT)$/.test(tag) || (e.target && e.target.isContentEditable)) return;
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  if (k === 'Enter' && e.target && e.target.dataset && e.target.dataset.issue) {
    e.preventDefault();
    state.focusId = e.target.dataset.issue;
    return void go('#/i/' + encodeURIComponent(e.target.dataset.issue));
  }
  const lk = k.toLowerCase();
  if (lk === 'g') {
    gAt = Date.now();
    return;
  }
  if (lk === 'p' && Date.now() - gAt < 1200) {
    gAt = 0;
    return void go('#/prs');
  }
  if (lk === 'c') {
    e.preventDefault();
    return void openNewTask();
  }
  if (lk === 'j') return void moveFocus(1);
  if (lk === 'k') return void moveFocus(-1);
  if (k === 'Enter' && state.focusId) return void go('#/i/' + encodeURIComponent(state.focusId));
  if (k === '/') {
    const f = $('.bsearch', main);
    if (f) {
      e.preventDefault();
      f.focus();
      f.select();
    }
  }
});

// ---- boot ----------------------------------------------------------------------------------------
addEventListener('hashchange', () => {
  parseRoute();
  closeOverlays(false);
  render();
});
onChange((why) => {
  if (why === 'data') dmk.feed();
  if (why !== 'error' || !state.loaded) render();
});
setupDrag(main);
applyTheme(themeBtn);
syncDmBtn(dmk.isOn());
parseRoute();
render();
startPolling();
dmk.init();

// For the tests / console only.
window.__agentHub = { state, filtered, issues, render };
