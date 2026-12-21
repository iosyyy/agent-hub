import { html, safeUrl } from '../html.js';
import { colLabel, colDot, ciOf, prLabel, prStatusText, ago, hhmm, DOC_KIND } from '../util.js';
import { state, issues, projectById, projectName, issuePrs, filtered, now, needsMe } from '../store.js';
import { wbtn } from './panel.js';
import { columns, filterBar, fixtureTag } from './board.js';

function docRow(d, n) {
  return html`<a class="doc plain" href="#/d/${encodeURIComponent(d.id)}"><div class="th">${DOC_KIND[d.kind] || d.kind || 'Doc'}</div><div><b>${d.title}</b><div class="m">${d.kind || 'doc'} · ${n ? `linked to ${n} tasks` : 'on the requirement'}</div></div></a>`;
}

export function projectDocs(list, p) {
  const m = new Map();
  for (const d of (p && p.docs) || []) m.set(d.id, { d, n: 0 });
  for (const i of list) for (const d of i.docs) m.set(d.id, { d, n: (m.get(d.id) || { n: 0 }).n + 1 });
  const order = { design: 0, spec: 1, report: 2 };
  return [...m.values()].sort((a, b) => (order[a.d.kind] ?? 9) - (order[b.d.kind] ?? 9));
}

function projectPrs(list) {
  const m = new Map();
  for (const i of list) for (const p of issuePrs(i)) m.set(p.url, { p, i });
  return [...m.values()];
}

function timeline(list) {
  const ids = new Set(list.map((i) => 'issue:' + i.id));
  const evs = (state.board ? state.board.events : []).filter((e) => ids.has(e.ref)).sort((a, b) => a.ts - b.ts);
  if (!evs.length) return html`<div class="step" style="color:var(--ter)">No events yet</div>`;
  const n = now();
  return html`<div class="tl">${evs.map((e) => {
    const cls = e.kind === 'ci_red' || e.kind === 'attention' ? 'warn' : e.kind === 'merged' || e.kind === 'major' ? 'ok' : '';
    const t = n - e.ts < 3600 ? ago(e.ts, n) : hhmm(e.ts);
    return html`<div class="${cls}">${e.text} · ${t}</div>`;
  })}</div>`;
}

export function projectView() {
  const p = projectById(state.route.id);
  if (!state.loaded) return html`<div class="head"><div class="crumb">Requirement</div><div class="title"><h1>Loading…</h1></div></div>`;
  if (!p) return html`<div class="head"><div class="crumb">Requirement</div><div class="title"><h1>No such requirement</h1></div></div><div class="note">It may have been merged or archived. <a class="link" href="#/">Back to the board</a></div>`;
  const all = issues().filter((i) => i.project_id === p.id);
  const live = all.filter((i) => !i.archived);
  const list = filtered(all);
  const repoCount = new Set(live.map((i) => i.repo).filter(Boolean)).size;
  const docs = projectDocs(all, p);
  const prs = projectPrs(all).filter((x) => x.p.state === 'OPEN');
  const tab = state.route.tab || '';
  const base = '#/p/' + encodeURIComponent(p.id);
  const auto = String(p.source || '').startsWith('auto');
  const renaming = state.renaming === p.id;
  const rk = 'rename-' + p.id;
  const h1 = renaming
    ? html`<input class="rename" data-keep="${rk}" data-draft="${rk}" value="${state.drafts[rk] ?? p.title}" aria-label="Requirement name"><button type="button" class="btn pri" data-act="rename-save" data-id="${p.id}">Save</button><button type="button" class="btn" data-act="rename-cancel">Cancel</button>`
    : html`<h1>${projectName(p)}</h1>`;
  const acts = renaming
    ? ''
    : html`${wbtn(p.pinned ? 'Unpin' : 'Pin', html`data-act="pin" data-id="${p.id}" data-on="${p.pinned ? 0 : 1}"`, 'link linkbtn')}${wbtn('Rename', html`data-act="rename" data-id="${p.id}"`, 'link linkbtn')}${wbtn(p.archived ? 'Unarchive' : 'Archive', html`data-act="proj-archive" data-id="${p.id}" data-on="${p.archived ? 0 : 1}"`, 'link linkbtn')}`;
  const T = (id, label) => html`<a class="tab${tab === id ? ' on' : ''}" href="${base}${id ? '/' + id : ''}">${label}</a>`;
  const head = html`<div class="head"><div class="crumb">Requirements / ${p.key || p.title}</div><div class="title">${h1}${fixtureTag()}${p.archived ? html`<span class="tag">Archived</span>` : ''}<span class="tag">${auto ? 'Created automatically' : 'Created by hand'}${p.evidence ? ` · ${p.evidence}` : ''}</span><span class="tag">${p.issue_count ?? live.length} tasks · ${Array.isArray(p.repos) ? p.repos.length : repoCount}  repos</span>${p.key ? html`<span class="link off" title="No Jira address configured yet">Open in Jira</span>` : ''}${acts}</div>
  <div class="tabs">${T('', 'Overview')}${T('board', 'Task board')}${T('docs', `Doc ${docs.length}`)}${T('prs', `PR ${prs.length}`)}${T('timeline', 'Timeline')}</div></div>`;

  if (tab === 'board') {
    return html`${head}${filterBar(all)}<div class="body">${columns(list, '')}</div>`;
  }
  if (tab === 'docs') {
    return html`${head}<div class="page" data-scroll="page"><div class="bar" style="padding-left:0;padding-right:0"><span class="grow"></span>${wbtn('+ Add a doc', html`data-act="doc-new" data-target="project:${p.id}"`)}</div>${docs.length ? docs.map((x) => docRow(x.d, x.n)) : html`<div class="note" style="padding:0">No docs yet</div>`}</div>`;
  }
  if (tab === 'prs') {
    return html`${head}<div class="page" data-scroll="page"><div class="box">${prs.length ? prs.map((x) => html`<div class="step"><span class="dot" style="background:${ciOf(x.p).color}"></span><a class="plain" href="${safeUrl(x.p.url)}" target="_blank" rel="noopener">${prLabel(x.p)}</a> · ${prStatusText(x.p)}<span class="grow"></span><a class="link" href="#/i/${encodeURIComponent(x.i.id)}">${x.i.title}</a></div>`) : html`<div class="step" style="color:var(--ter)">No open PRs</div>`}</div></div>`;
  }
  if (tab === 'timeline') {
    return html`${head}<div class="page" data-scroll="page"><div class="box"><h3>Timeline</h3>${timeline(all)}</div></div>`;
  }
  const attn = list.filter((i) => needsMe(i));
  return html`${head}
 <div class="page" data-scroll="page">${filterBar(all, { search: false, padLeft: false })}
 <div class="grid2"><div>
  <div class="box"><h3>Needs you</h3>${attn.length ? attn.map((i) => html`${i.needs ? html`<a class="need plain" href="#/i/${encodeURIComponent(i.id)}">✋ ${i.title}: ${i.needs}</a>` : ''}${i.ci_red ? issuePrs(i).filter((x) => ciOf(x).fail).map((x) => html`<a class="need ci-red plain" href="#/i/${encodeURIComponent(i.id)}">✗ ${prLabel(x)} ${ciOf(x).text}</a>`) : ''}`) : html`<div class="step" style="color:var(--ter)">Nothing waits on you</div>`}</div>
  <div class="box"><h3>Tasks</h3>${list.length ? list.map((i) => html`<a class="step plain" href="#/i/${encodeURIComponent(i.id)}"><span class="dot" style="background:${colDot(i.column)}"></span>${i.title}<span class="grow"></span><span class="tag">${colLabel(i.column)}</span></a>`) : html`<div class="step" style="color:var(--ter)">No tasks</div>`}</div>
 </div><div>
  <div class="box"><h3>Docs and designs${wbtn('+ Add', html`data-act="doc-new" data-target="project:${p.id}"`, 'link linkbtn')}</h3>${docs.length ? docs.map((x) => docRow(x.d, x.n)) : html`<div class="step" style="color:var(--ter)">No docs yet</div>`}</div>
  <div class="box"><h3>Timeline</h3>${timeline(all)}</div>
 </div></div></div>`;
}
