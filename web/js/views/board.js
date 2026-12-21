import { html } from '../html.js';
import { COLS, PHASE2 } from '../util.js';
import { state, issues, issueById, filtered, repos } from '../store.js';
import { card } from './card.js';
import { panel } from './panel.js';

export function fixtureTag() {
  return state.fixture ? html`<span class="tag" title="Not connected to /api/v2/board; showing the sample data in web/fixtures">Sample data</span>` : '';
}

export function boardTabs(on) {
  return html`<div class="tabs" role="tablist"><a class="tab${on === 'board' ? ' on' : ''}" href="#/">Board</a><span class="tab off" title="${PHASE2}">List</span><a class="tab${on === 'prs' ? ' on' : ''}" href="#/prs">PRs and CI</a><span class="tab off" title="${PHASE2}">Timeline</span></div>`;
}

export function filterBar(list, { search = true, padLeft = true } = {}) {
  const f = state.filters;
  return html`<div class="bar"${padLeft ? '' : html` style="padding-left:0"`}>${search ? html`<input class="bsearch" data-keep="filter" placeholder="Filter the board (/)" aria-label="Filter the board" value="${f.q}">` : ''}<button class="facet${f.repo ? '' : ' on'}" data-repo="">All repos</button>${repos(list).map(([r, n]) => html`<button class="facet${f.repo === r ? ' on' : ''}" data-repo="${r}">${r}${search ? '' : ` ${n}`}</button>`)}${search ? html`<span class="grow"></span><button class="facet${f.mine ? ' on' : ''}" data-act="mine" aria-pressed="${f.mine}">Only what waits on me</button><button class="facet${f.archived ? ' on' : ''}" data-act="archived" aria-pressed="${f.archived}">Show archived</button>` : ''}</div>`;
}

export function columns(list, selId) {
  if (!state.loaded) {
    return html`<div class="board">${COLS.map(([, l]) => html`<section class="col"><div class="colh">${l}</div><div class="cards"><div class="skel"></div><div class="skel"></div></div></section>`)}</div>`;
  }
  if (!issues().length) {
    return html`<div class="board"><div class="empty"><h3>No tasks yet</h3>Press C to create one, or wait for agents to start work</div></div>`;
  }
  return html`<div class="board" data-scroll="board">${COLS.map(([id, l]) => {
    let cs = list.filter((i) => i.column === id);
    // Done shows the last 24 hours unless asked
    let older = 0;
    if (id === 'done' && !state.filters.older) {
      const cut = Date.now() / 1000 - 86400;
      older = cs.filter((i) => i.last_at < cut).length;
      cs = cs.filter((i) => i.last_at >= cut);
    }
    return html`<section class="col" aria-label="${l}" data-col="${id}"><div class="colh">${l} <b>${cs.length}</b>${id === 'todo' ? html`<button class="add" data-act="new" title="New (C)" aria-label="New task">+</button>` : ''}</div><div class="cards" data-scroll="col-${id}">${cs.map((i) => card(i, { sel: i.id === selId, focus: i.id === state.focusId }))}${id === 'done' && (older || state.filters.older) ? html`<button class="more-done" data-act="older">${state.filters.older ? 'Only finished in the last 24 hours' : `Show ${older} finished earlier`}</button>` : ''}</div></section>`;
  })}</div>`;
}

export function boardView() {
  const sel = state.route.id ? issueById(state.route.id) : null;
  const list = filtered(issues());
  const mine = state.filters.mine;
  return html`<div class="head"><div class="crumb">Requirements / ${mine ? 'Waiting on me' : 'All requirements'}</div><div class="title"><h1>Board</h1>${fixtureTag()}</div>
  ${boardTabs('board')}</div>
 ${filterBar(issues())}
 <div data-slot="dm"></div>
 <div class="body">${columns(list, sel && sel.id)}${sel ? panel(sel) : ''}</div>`;
}

