// Data, route and URL filters. Views read from here; nothing here touches the DOM.

const FIXTURE_URL = new URL('../fixtures/board-v2.json', import.meta.url).href;
const API_URL = '/api/v2/board';
const POLL_MS = 5000;

export const state = {
  board: null,
  fixture: new URLSearchParams(location.search).has('fixture'),
  loaded: false,
  error: '',
  etag: '',
  route: { name: 'board', id: '', tab: '' },
  filters: { repo: '', mine: false, archived: false, older: false, q: '' },
  focusId: '',
  olderOpen: false,
  // Text typed into inline fields (message boxes, rename) survives the 5 s re-render.
  drafts: {},
  // Run logs that are open in the panel: runId -> {log, loading, error, at}
  logs: {},
  // GET /api/v2/docs/<id> replies: docId -> {doc, links} | {error}
  docs: {},
};

const listeners = new Set();
export const onChange = (fn) => listeners.add(fn);
const emit = (why) => listeners.forEach((fn) => fn(why));

// ---- data -------------------------------------------------------------------------------------
let lastText = '';
async function fetchFixture() {
  const r = await fetch(FIXTURE_URL, { cache: 'no-store' });
  if (!r.ok) throw new Error(`fixture ${r.status}`);
  return r.text();
}

let inflight = null;
function load() {
  if (!inflight) inflight = loadOnce().finally(() => (inflight = null));
  return inflight;
}

// Force a fresh read right after a write (no ETag, no "same text" short cut).
export async function reload() {
  if (inflight) await inflight.catch(() => {});
  state.etag = '';
  lastText = '';
  return load();
}

async function loadOnce() {
  let text = '';
  try {
    if (state.fixture) {
      text = await fetchFixture();
    } else {
      const headers = state.etag ? { 'If-None-Match': state.etag } : {};
      const r = await fetch(API_URL, { headers, cache: 'no-store' });
      if (r.status === 304) return;
      if (r.status === 404 && !state.loaded) {
        state.fixture = true;
        text = await fetchFixture();
      } else if (!r.ok) {
        throw new Error(`The API returned ${r.status}`);
      } else {
        state.etag = r.headers.get('ETag') || '';
        text = await r.text();
      }
    }
    state.error = '';
  } catch (e) {
    if (!state.loaded && !state.fixture) {
      // No server at all (static preview): fall back to the sample data.
      try {
        state.fixture = true;
        text = await fetchFixture();
      } catch (e2) {
        state.error = String(e2.message || e2);
        emit('error');
        return;
      }
    } else {
      state.error = String(e.message || e);
      emit('error');
      return;
    }
  }
  if (text === lastText) return;
  lastText = text;
  try {
    state.board = normalize(JSON.parse(text));
    state.loaded = true;
    emit('data');
  } catch (e) {
    state.error = 'Bad data format: ' + (e.message || e);
    emit('error');
  }
}

function normalize(b) {
  b.issues = Array.isArray(b.issues) ? b.issues : [];
  b.projects = Array.isArray(b.projects) ? b.projects : [];
  b.prs = Array.isArray(b.prs) ? b.prs : [];
  b.events = Array.isArray(b.events) ? b.events : [];
  b.agents = Array.isArray(b.agents) ? b.agents : [];
  b.health = Array.isArray(b.health) ? b.health : [];
  b.inbox_suggestions = Array.isArray(b.inbox_suggestions) ? b.inbox_suggestions : [];
  b.now = Number(b.now) || Date.now() / 1000;
  b.capabilities = b.capabilities && typeof b.capabilities === 'object' ? b.capabilities : null;
  for (const p of b.projects) p.docs = Array.isArray(p.docs) ? p.docs : [];
  for (const i of b.issues) {
    i.workspaces = Array.isArray(i.workspaces) ? i.workspaces : [];
    i.docs = Array.isArray(i.docs) ? i.docs : [];
    i.runs = Array.isArray(i.runs) ? i.runs : [];
    i.membership = i.membership || { source: 'inbox', evidence: '', locked: false };
  }
  return b;
}

export function startPolling() {
  load();
  setInterval(() => {
    if (!document.hidden) load();
  }, POLL_MS);
}

// ---- lookups ----------------------------------------------------------------------------------
export const issues = () => (state.board ? state.board.issues : []);
export const projects = () => (state.board ? state.board.projects : []);
export const issueById = (id) => issues().find((i) => i.id === id);
export const projectById = (id) => projects().find((p) => p.id === id);
export const projectName = (p) => (p ? (p.key ? `${p.key} ${p.title}` : p.title) : 'Unsorted');
export const now = () => (state.board ? state.board.now : Date.now() / 1000);

export function allDocs() {
  const m = new Map();
  const add = (d) => !m.has(d.id) && m.set(d.id, { ...d, issues: [], projects: [] });
  for (const i of issues()) for (const d of i.docs) add(d), m.get(d.id).issues.push(i);
  for (const p of projects()) for (const d of p.docs) add(d), m.get(d.id).projects.push(p);
  return [...m.values()];
}

// ---- capabilities (phase 2) ---------------------------------------------------------------------
export const caps = () => (state.board && state.board.capabilities) || {};
// Writes need the real service: never in fixture mode, never when the board says write: false.
export const canWrite = () => !state.fixture && !!caps().write;
export const canDispatch = () => canWrite() && !!caps().dispatch;
export const RO_TITLE = 'Read-only: not connected to the Agent Hub service';
export const contentPort = () => Number(caps().content_port || (state.board && state.board.content_port)) || 18801;
export const profiles = () => (Array.isArray(caps().profiles) ? caps().profiles : []);
export const profileByName = (n) => profiles().find((p) => p.name === n);

// "Send to a free profile": the default profile when it has a free slot, else any profile with one, else the default
// (it will queue).
export function freeProfile() {
  const ps = profiles();
  const free = (p) => (p.running || 0) + (p.queued || 0) < (p.cap || 0);
  const def = ps.find((p) => p.name === caps().default_profile);
  if (def && free(def)) return { p: def, free: true };
  const any = ps.find(free);
  if (any) return { p: any, free: true };
  return { p: def || ps[0] || null, free: false };
}

// The most recent hub run of an issue that is in one of the given states.
export function hubRun(i, states) {
  const ws = i.workspaces.filter((w) => w.run && (!states || states.includes(w.run.state)));
  return ws.length ? ws[ws.length - 1] : null;
}

// Optimistic local change; the write's reload() replaces it with the server's truth.
export function patchLocal(fn) {
  if (!state.board) return;
  fn(state.board);
  lastText = '';
  emit('ui');
}

export function issuePrs(i) {
  const out = [];
  const seen = new Set();
  for (const w of i.workspaces) for (const p of w.prs || []) if (!seen.has(p.url)) seen.add(p.url) && out.push(p);
  return out;
}

export const needsMe = (i) => i.column === 'attention' || !!i.ci_red;
export const isLive = (i) => i.workspaces.some((w) => w.live);

// A project pill is dashed (and gets the "Filed automatically · evidence" tag) when a rule, not the user, put the issue
// there and the reason is not simply the issue's own ticket key.
export function isAutoMember(i) {
  const m = i.membership || {};
  const p = projectById(i.project_id);
  if (!p || m.locked || m.source === 'manual' || m.source === 'inbox') return false;
  if (m.source === 'ticket' && i.key && p.key && i.key === p.key) return false;
  return true;
}

export function filtered(list) {
  const f = state.filters;
  const q = f.q.trim().toLowerCase();
  return list.filter((i) => {
    if (i.archived && !f.archived) return false;
    if (f.repo && i.repo !== f.repo) return false;
    if (f.mine && !needsMe(i)) return false;
    if (q) {
      const p = projectById(i.project_id);
      const hay = [i.title, i.key, i.repo, i.needs, i.last_step, p && projectName(p), ...i.workspaces.map((w) => w.branch)]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

export function repos(list = issues()) {
  const m = new Map();
  for (const i of list) if (i.repo && !i.archived) m.set(i.repo, (m.get(i.repo) || 0) + 1);
  return [...m.entries()];
}

// ---- route + URL query --------------------------------------------------------------------------
export function parseRoute() {
  const h = location.hash.replace(/^#/, '') || '/';
  const seg = h.split('/').filter(Boolean).map(decodeURIComponent);
  let r = { name: 'board', id: '', tab: '' };
  if (seg[0] === 'i' && seg[1]) r = { name: 'board', id: seg[1], tab: '' };
  else if (seg[0] === 'p' && seg[1]) r = { name: 'project', id: seg[1], tab: seg[2] || '' };
  else if (seg[0] === 'd' && seg[1]) r = { name: 'doc', id: seg[1], tab: '' };
  else if (seg[0] === 'inbox') r = { name: 'inbox', id: '', tab: '' };
  else if (seg[0] === 'prs') r = { name: 'prs', id: '', tab: '' };
  state.route = r;
  const sp = new URLSearchParams(location.search);
  state.filters = {
    repo: sp.get('repo') || '',
    mine: sp.get('mine') === '1',
    archived: sp.get('archived') === '1',
    older: sp.get('older') === '1',
    q: sp.get('q') || '',
  };
}

export function go(hash) {
  if (location.hash === hash) return;
  location.hash = hash;
}

export function setFilters(patch) {
  Object.assign(state.filters, patch);
  const sp = new URLSearchParams(location.search);
  const f = state.filters;
  const put = (k, v) => (v ? sp.set(k, v) : sp.delete(k));
  put('repo', f.repo);
  put('mine', f.mine ? '1' : '');
  put('archived', f.archived ? '1' : '');
  put('older', f.older ? '1' : '');
  put('q', f.q);
  const qs = sp.toString();
  history.replaceState(null, '', location.pathname + (qs ? '?' + qs : '') + location.hash);
  emit('filters');
}

// ---- local preferences ------------------------------------------------------------------------
export function pref(key, fallback) {
  try {
    const v = localStorage.getItem('agent-hub.' + key);
    return v === null ? fallback : JSON.parse(v);
  } catch (e) {
    return fallback;
  }
}
export function setPref(key, value) {
  try {
    localStorage.setItem('agent-hub.' + key, JSON.stringify(value));
  } catch (e) {
    /* private mode */
  }
}

export const refresh = () => emit('ui');
