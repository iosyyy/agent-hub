import { html, safeUrl } from '../html.js';
import { typeIcon, colLabel, prLabel, ago, DOC_KIND } from '../util.js';
import { state, issues, projects, projectById, projectName, allDocs, now, issueById } from '../store.js';

// ---- ⌘K palette --------------------------------------------------------------------------------
export const pal = { q: '', sel: 0, remote: [], items: [] };

function hl(text, q) {
  const t = String(text || '');
  if (!q) return t;
  const i = t.toLowerCase().indexOf(q.toLowerCase());
  if (i < 0) return t;
  return html`${t.slice(0, i)}<mark>${t.slice(i, i + q.length)}</mark>${t.slice(i + q.length)}`;
}

function localResults(q) {
  const ql = q.trim().toLowerCase();
  const has = (...xs) => !ql || xs.filter(Boolean).join(' ').toLowerCase().includes(ql);
  const out = [];
  for (const i of issues()) {
    const p = projectById(i.project_id);
    const branches = i.workspaces.map((w) => w.branch).join(' ');
    if (has(i.title, i.key, branches, i.needs)) {
      out.push({ kind: 'issue', id: i.id, title: i.title, sub: `${p ? p.key || p.title : 'Unsorted'} · ${colLabel(i.column)}`, type: i.type, href: `#/i/${encodeURIComponent(i.id)}` });
    }
  }
  for (const p of projects()) {
    if (has(p.key, p.title)) out.push({ kind: 'project', id: p.id, title: projectName(p), sub: `${p.issue_count ?? 0} tasks`, href: `#/p/${encodeURIComponent(p.id)}` });
  }
  for (const pr of state.board ? state.board.prs : []) {
    if (has(pr.title, prLabel(pr), pr.branch)) out.push({ kind: 'pr', id: pr.url, title: `${prLabel(pr)} ${pr.title}`, sub: pr.branch || '', href: pr.url, ext: true });
  }
  for (const d of allDocs()) {
    if (has(d.title, d.kind)) out.push({ kind: 'doc', id: d.id, title: d.title, sub: DOC_KIND[d.kind] || d.kind || 'Doc', href: `#/d/${encodeURIComponent(d.id)}` });
  }
  return out;
}

function mergeRemote(local) {
  const seen = new Set(local.map((x) => x.kind + ':' + x.id));
  const extra = [];
  for (const r of pal.remote) {
    if (!r || !r.kind || r.kind === 'action' || seen.has(r.kind + ':' + r.id)) continue;
    seen.add(r.kind + ':' + r.id);
    let href = '';
    if (r.href && safeUrl(r.href)) href = safeUrl(r.href);
    else if (r.kind === 'issue') href = `#/i/${encodeURIComponent(r.id)}`;
    else if (r.kind === 'project') href = `#/p/${encodeURIComponent(r.id)}`;
    else if (r.kind === 'doc') href = `#/d/${encodeURIComponent(r.id)}`;
    else if (r.kind === 'pr') href = safeUrl(r.id);
    const i = r.kind === 'issue' ? issueById(r.id) : null;
    extra.push({ kind: r.kind, id: r.id, title: r.title, sub: r.sub || r.hit || '', type: i && i.type, href, ext: /^https?:/.test(href) && !href.startsWith(location.origin) });
  }
  return local.concat(extra);
}

const GROUPS = [
  ['issue', 'Tasks'],
  ['project', 'Requirement'],
  ['pr', 'PR'],
  ['doc', 'Doc'],
];

export function paletteItems() {
  const q = pal.q.trim();
  let res = mergeRemote(localResults(q));
  const cap = q ? 8 : 5;
  const groups = GROUPS.map(([k, l]) => [l, res.filter((r) => r.kind === k).slice(0, cap)]).filter(([, xs]) => xs.length);
  const actions = [
    { kind: 'action', id: 'new', title: q ? `+ New task: “${q.length > 24 ? q.slice(0, 24) + ' …' : q + ' …'}”` : '+ New task', sub: 'C' },
    { kind: 'action', id: 'new-project', title: q ? `+ New requirement: “${q.length > 24 ? q.slice(0, 24) + ' …' : q + ' …'}”` : '+ New requirement', sub: '' },
    { kind: 'action', id: 'prs', title: 'Open the PRs and CI view', sub: 'G P', href: '#/prs' },
  ];
  groups.push(['Actions', actions]);
  pal.items = groups.flatMap(([, xs]) => xs);
  if (pal.sel >= pal.items.length) pal.sel = Math.max(0, pal.items.length - 1);
  return groups;
}

export function paletteList() {
  const q = pal.q.trim();
  let n = -1;
  const groups = paletteItems();
  return html`${groups.map(([label, xs]) => html`<div class="g"><div class="gh">${label}</div>${xs.map((x) => {
    n += 1;
    return html`<div class="it${n === pal.sel ? ' on' : ''}" data-pal="${n}" role="option" aria-selected="${n === pal.sel}">${x.kind === 'issue' ? typeIcon(x.type) : ''}<span class="itt">${x.kind === 'action' ? x.title : hl(x.title, q)}</span><span class="s">${x.sub}</span></div>`;
  })}</div>`)}`;
}

export function paletteView() {
  return html`<div class="pal" role="dialog" aria-modal="true" aria-label="Command palette">
  <input data-keep="pal" value="${pal.q}" placeholder="Search requirements, tasks, PRs, branches" aria-label="Search" autocomplete="off">
  <div class="pal-list" role="listbox">${paletteList()}</div>
  <div class="foot"><span><kbd>↑↓</kbd> Choose</span><span><kbd>↵</kbd> Open</span><span><kbd>Esc</kbd> Close</span><span style="margin-left:auto">Searches titles, tickets, branches, PRs, doc text; conversation text is not indexed yet</span></div></div>`;
}

// ---- bell ---------------------------------------------------------------------------------------
export function readSet(prefRead) {
  return new Set(prefRead || []);
}

export function eventMeta(e) {
  const m = /^issue:(.+)$/.exec(e.ref || '');
  const i = m ? issueById(m[1]) : null;
  const p = i ? projectById(i.project_id) : null;
  let lead = '';
  if (e.kind === 'attention' && i && i.needs) lead = i.needs;
  else if (e.major && e.kind === 'major') lead = 'Progress page major steps';
  else lead = p ? p.key || p.title : i ? 'Unsorted' : '';
  return [lead, ago(e.ts, now())].filter(Boolean).join(' · ');
}

export const EV_COLOR = { attention: 'var(--yellow)', ci_red: 'var(--red)', fail: 'var(--red)', major: 'var(--green)', merged: 'var(--green)', review: 'var(--blue)' };

export function bellView(events, isUnread, tools = { theme: '', danmaku: true }) {
  return html`<div class="h">Notifications <button class="link linkbtn" data-act="read-all">Mark all as read</button></div>
  <div class="bell-list">${events.length ? events.map((e) => html`<button class="ev${isUnread(e) ? ' unread' : ''}" data-ev="${e.id}"><span class="dot" style="background:${EV_COLOR[e.kind] || 'var(--blue)'};margin-top:6px"></span><div>${e.text}<div class="m">${eventMeta(e)}</div></div></button>`) : html`<div class="ev"><div class="m">No notifications yet</div></div>`}</div>
  <div class="hint" style="margin:10px 14px">Browser notifications and sounds: <b>not on yet</b> (this switch is added only after your yes).</div>
  <div class="bell-tools"><button class="btn" data-act="theme">Theme: ${tools.theme}</button><button class="btn" data-act="danmaku">Ticker: ${tools.danmaku ? 'on' : 'off'}</button></div>`;
}
