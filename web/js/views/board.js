import { html } from '../html.js';
import { COLS, PHASE2 } from '../util.js';
import { state, issues, issueById, filtered, repos } from '../store.js';
import { card } from './card.js';
import { panel } from './panel.js';

export function fixtureTag() {
  return state.fixture ? html`<span class="tag" title="没有连上 /api/v2/board，显示的是 web/fixtures 里的示例数据">示例数据</span>` : '';
}

export function boardTabs(on) {
  return html`<div class="tabs" role="tablist"><a class="tab${on === 'board' ? ' on' : ''}" href="#/">看板</a><span class="tab off" title="${PHASE2}">列表</span><a class="tab${on === 'prs' ? ' on' : ''}" href="#/prs">PR 与 CI</a><span class="tab off" title="${PHASE2}">时间线</span></div>`;
}

export function filterBar(list, { search = true, padLeft = true } = {}) {
  const f = state.filters;
  return html`<div class="bar"${padLeft ? '' : html` style="padding-left:0"`}>${search ? html`<input class="bsearch" data-keep="filter" placeholder="筛选看板（/）" aria-label="筛选看板" value="${f.q}">` : ''}<button class="facet${f.repo ? '' : ' on'}" data-repo="">全部仓库</button>${repos(list).map(([r, n]) => html`<button class="facet${f.repo === r ? ' on' : ''}" data-repo="${r}">${r}${search ? '' : ` ${n}`}</button>`)}${search ? html`<span class="grow"></span><button class="facet${f.mine ? ' on' : ''}" data-act="mine" aria-pressed="${f.mine}">只看等我的</button><button class="facet${f.archived ? ' on' : ''}" data-act="archived" aria-pressed="${f.archived}">显示已归档</button>` : ''}</div>`;
}

export function columns(list, selId) {
  if (!state.loaded) {
    return html`<div class="board">${COLS.map(([, l]) => html`<section class="col"><div class="colh">${l}</div><div class="cards"><div class="skel"></div><div class="skel"></div></div></section>`)}</div>`;
  }
  if (!issues().length) {
    return html`<div class="board"><div class="empty"><h3>还没有任务</h3>按 C 新建，或者等 agent 开工后自动出现</div></div>`;
  }
  return html`<div class="board" data-scroll="board">${COLS.map(([id, l]) => {
    let cs = list.filter((i) => i.column === id);
    // 已完成 shows the last 24 hours unless asked
    let older = 0;
    if (id === 'done' && !state.filters.older) {
      const cut = Date.now() / 1000 - 86400;
      older = cs.filter((i) => i.last_at < cut).length;
      cs = cs.filter((i) => i.last_at >= cut);
    }
    return html`<section class="col" aria-label="${l}" data-col="${id}"><div class="colh">${l} <b>${cs.length}</b>${id === 'todo' ? html`<button class="add" data-act="new" title="新建（C）" aria-label="新建任务">＋</button>` : ''}</div><div class="cards" data-scroll="col-${id}">${cs.map((i) => card(i, { sel: i.id === selId, focus: i.id === state.focusId }))}${id === 'done' && (older || state.filters.older) ? html`<button class="more-done" data-act="older">${state.filters.older ? '只看 24 小时内完成的' : `显示更早完成的 ${older} 个`}</button>` : ''}</div></section>`;
  })}</div>`;
}

export function boardView() {
  const sel = state.route.id ? issueById(state.route.id) : null;
  const list = filtered(issues());
  const mine = state.filters.mine;
  return html`<div class="head"><div class="crumb">需求 / ${mine ? '等我处理' : '全部需求'}</div><div class="title"><h1>看板</h1>${fixtureTag()}</div>
  ${boardTabs('board')}</div>
 ${filterBar(issues())}
 <div data-slot="dm"></div>
 <div class="body">${columns(list, sel && sel.id)}${sel ? panel(sel) : ''}</div>`;
}

