import { html, cssColor } from '../html.js';
import { AV, profileLetter } from '../util.js';
import { state, issues, projects, now, needsMe, canWrite, RO_TITLE } from '../store.js';

const DAY = 86400;

function projNav(p, on) {
  const letter = (p.key || p.title || '?').trim()[0].toUpperCase();
  return html`<a class="nav${on ? ' on' : ''}" href="#/p/${encodeURIComponent(p.id)}"><span class="ic" style="background:${cssColor(p.color, '#738496')}">${letter}</span><span class="n">${p.key ? `${p.key} ${p.title}` : p.title}</span>${p.pinned ? html`<span class="pin">Pin</span>` : ''}<span class="c">${p.issue_count ?? ''}</span></a>`;
}

export function sidebar() {
  const b = state.board;
  const r = state.route;
  const live = issues().filter((i) => !i.archived);
  const mineN = live.filter(needsMe).length;
  const inboxN = live.filter((i) => !i.project_id).length;
  const n = now();
  const ps = projects().filter((p) => !p.archived);
  const recent = ps
    .filter((p) => p.pinned || n - (p.last_at || 0) <= 14 * DAY)
    .sort((a, b2) => (b2.pinned ? 1 : 0) - (a.pinned ? 1 : 0) || (b2.last_at || 0) - (a.last_at || 0));
  const older = ps.filter((p) => !recent.includes(p)).sort((a, b2) => (b2.last_at || 0) - (a.last_at || 0));
  const onBoard = r.name === 'board';
  return html`
  <a class="nav${onBoard && !state.filters.mine ? ' on' : ''}" href="#/" data-act="all"><span class="ic" style="background:#579dff">All</span><span class="n">All requirements</span><span class="c">${state.loaded ? live.length : ''}</span></a>
  <a class="nav${onBoard && state.filters.mine ? ' on' : ''}" href="#/" data-act="mine-nav"><span class="ic" style="background:#f5cd47;color:#111">✋</span><span class="n">Waiting on me</span><span class="c">${state.loaded ? mineN : ''}</span></a>
  <a class="nav${r.name === 'inbox' ? ' on' : ''}" href="#/inbox"><span class="ic" style="background:#738496">?</span><span class="n">Unsorted</span><span class="c">${state.loaded ? inboxN : ''}</span></a>
  <h4>Requirements (= projects, last 14 days)${canWrite() ? html`<button class="h4add" data-act="new-project" title="New requirement" aria-label="New requirement">+</button>` : html`<button class="h4add" disabled title="${RO_TITLE}" aria-label="New requirement">+</button>`}</h4>
  ${recent.map((p) => projNav(p, r.name === 'project' && r.id === p.id))}
  ${older.length ? html`<button class="nav navbtn" data-act="older-proj" aria-expanded="${state.olderOpen}"><span class="ic" style="background:var(--line2)">…</span><span class="n">Older requirements</span><span class="c">${older.length}</span></button>` : ''}
  ${state.olderOpen ? older.map((p) => projNav(p, r.name === 'project' && r.id === p.id)) : ''}
  <h4>Agent profiles</h4>
  ${(b ? b.agents : []).map((a) => {
    const L = profileLetter(a.profile);
    const busy = (a.running || 0) > 0;
    return html`<div class="agent"><span class="av" style="background:${cssColor(AV[L], '#9fadbc')}">${L}<i style="background:${busy ? 'var(--green)' : 'var(--ter)'}"></i></span>${a.label || a.profile}<span class="s"${busy ? html` style="color:var(--green)"` : ''}>${a.running || 0} / ${a.cap || 0} ${busy ? 'running' : 'idle'}</span></div>`;
  })}
  <div class="health">${(b ? b.health : []).map((h) => {
    const c = h.level === 'warn' ? 'var(--yellow)' : h.ok === false || h.level === 'error' ? 'var(--red)' : 'var(--green)';
    return html`<span><i class="dot" style="background:${c}"></i>${h.note || h.source}</span>`;
  })}</div>`;
}
