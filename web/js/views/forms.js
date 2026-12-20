// Phase-2 dialogs and the pick-one popover. Every dialog reuses the draft's .dlg / .f / .two / .opts / .hint
// pieces (design/board-v2.html screen 6); the popover reuses the ⌘K rows (.pal .gh / .it) on a bell-like surface.
import { html, cssColor } from '../html.js';
import { colLabel, COLS, DOC_KIND } from '../util.js';
import {
  state, projects, projectById, projectName, issueById, issues, caps, canWrite, canDispatch, RO_TITLE, profiles,
  freeProfile, profileByName,
} from '../store.js';

const FALLBACK_REPOS = [];
const NO_PATH = '本机没找到这个仓库';
export const NO_DISPATCH = '本机找不到仓库或运行程序，暂时不能派发';

const roNote = () => (canWrite() ? '' : html`<div class="phase2note">${RO_TITLE}</div>`);
const err = () => html`<div class="formerr" role="alert" data-err></div>`;
const off = (extra = '') => (canWrite() ? '' : html` disabled title="${RO_TITLE}"${extra}`);

function repoList() {
  const rs = caps().repos;
  return Array.isArray(rs) && rs.length ? rs : FALLBACK_REPOS;
}

function freeSmall() {
  const { p, free } = freeProfile();
  if (!p) return '现在没有可用的档位';
  return free ? `现在是 ${p.label || p.name}（${p.running || 0} / ${p.cap || 0} 在跑）` : `都在忙，会排队给 ${p.label || p.name}`;
}

function budgetModeFields(dim) {
  const c = caps();
  const modes = Array.isArray(c.permission_modes) && c.permission_modes.length ? c.permission_modes : ['default', 'acceptEdits', 'plan'];
  const def = c.default_permission_mode || 'acceptEdits';
  const budget = c.default_budget_usd ?? 3;
  return html`<div class="two runopts"${dim ? html` style="opacity:.5"` : ''}>
    <div class="f"><label for="nb">本单预算上限（美元，必填）</label><input id="nb" inputmode="decimal" value="${budget}" placeholder="默认 ${budget}"></div>
    <div class="f"><label for="nm">权限模式</label><select id="nm">${modes.map((m) => html`<option value="${m}"${m === def ? ' selected' : ''}>${m}</option>`)}</select></div>
  </div>`;
}

const DISPATCH_HINT = html`<div class="hint">派发后：从最新 origin/main 建 worktree，agent 在里面干活；同一仓库同时只跑一个写代码的任务；做完只开草稿 PR，<b>永不自动合并</b>。"有空的档位"= 该模型还有并发名额，不是往已有对话里塞任务。</div>`;

// ---- new task (screen 6) --------------------------------------------------------------------------
export function newTaskView(prefill = '') {
  const r = state.route;
  const cur = r.name === 'project' ? projectById(r.id) : r.name === 'board' && r.id ? projectById((issueById(r.id) || {}).project_id) : null;
  const ps = projects().filter((p) => !p.archived);
  const repos = repoList();
  const guess = cur && Array.isArray(cur.repos) ? repos.find((x) => x.path !== null && cur.repos.includes(x.short)) : null;
  const firstOk = guess || repos.find((x) => x.path !== null) || repos[0];
  const label = (name, fb) => (profileByName(name) || {}).label || fb;
  const opus = label('opus', 'Claude Opus 5.5');
  const dis = canDispatch() ? '' : html` disabled title="${canWrite() ? NO_DISPATCH : RO_TITLE}"`;
  return html`<form class="dlg" role="dialog" aria-modal="true" aria-label="新建任务" data-form="new" novalidate>
  <h2>新建任务</h2>
  <div class="f"><label for="nt">标题</label><input id="nt" value="${prefill}" placeholder="一句话说清要做什么" autocomplete="off"></div>
  <div class="f"><label for="nd">任务说明（原样交给 agent）</label><textarea id="nd" placeholder="背景、验收标准、要附的截图或报告"></textarea></div>
  <div class="two">
    <div class="f"><label for="np">需求</label><select id="np" data-newproj>${cur ? html`<option value="${cur.id}" selected>${projectName(cur)}（自动识别）</option>` : ''}${ps.filter((p) => p !== cur).map((p) => html`<option value="${p.id}">${projectName(p)}</option>`)}<option value=""${cur ? '' : ' selected'}>未归类</option><option value="__new">＋ 新需求…</option></select></div>
    <div class="f"><label for="nr">仓库</label><select id="nr">${repos.map((x) => html`<option value="${x.name}"${x.path === null ? html` disabled title="${NO_PATH}"` : ''}${x === firstOk ? ' selected' : ''}>${x.name}${x === guess ? '（从需求推断）' : ''}${x.path === null ? '（本机没有）' : ''}</option>`)}</select></div>
  </div>
  <div class="f" data-newproj-f hidden><label for="npn">新需求名称</label><input id="npn" placeholder="例如：Catalog 窄屏修复" autocomplete="off"></div>
  <div class="f"><label>谁来做</label>
    <div class="opts" role="radiogroup" aria-label="谁来做">
      <div class="opt on" role="radio" aria-checked="true" tabindex="0" data-who="todo">只建任务，先不派<small>放进"待办"，之后再派或自己做</small></div>
      <div class="opt" role="radio" aria-checked="false" tabindex="0" data-who="free">派给有空的档位<small>${freeSmall()}</small></div>
      <div class="opt" role="radio" aria-checked="false" tabindex="0" data-who="opus">${/^Claude/.test(opus) ? opus : 'Claude ' + opus}<small>设计、跨仓库、难题</small></div>
      <div class="opt" role="radio" aria-checked="false" tabindex="0" data-who="codex">${label('codex', 'Codex gpt-6.3')}<small>并行切片、复核</small></div>
    </div></div>
  ${budgetModeFields(true)}
  ${DISPATCH_HINT}
  ${err()}
  <div class="btnrow" style="justify-content:flex-end"><button type="button" class="btn" data-act="close-ov">取消</button><button type="button" class="btn" data-act="create-todo"${off()}>只建任务</button><button type="button" class="btn pri" data-act="create-dispatch"${dis}>创建并派发</button></div>
  ${roNote()}
</form>`;
}

// ---- ＋ 再派一个 ---------------------------------------------------------------------------------
export function dispatchView(issueId) {
  const i = issueById(issueId);
  const ps = profiles();
  const dis = canDispatch() ? '' : html` disabled title="${canWrite() ? NO_DISPATCH : RO_TITLE}"`;
  const use = { opus: '设计、跨仓库、难题', sonnet: '小修小改、审查', codex: '并行切片、复核' };
  return html`<form class="dlg" role="dialog" aria-modal="true" aria-label="再派一个" data-form="dispatch" data-issue-id="${issueId}" novalidate>
  <h2>再派一个</h2>
  <div class="hint" style="margin-bottom:12px">${i ? i.title : '这个任务'}${i && i.repo ? ` · ${i.repo}` : ''}</div>
  <div class="f"><label>谁来做</label>
    <div class="opts" role="radiogroup" aria-label="谁来做">
      <div class="opt on" role="radio" aria-checked="true" tabindex="0" data-who="free">派给有空的档位<small>${freeSmall()}</small></div>
      ${ps.map((p) => html`<div class="opt" role="radio" aria-checked="false" tabindex="0" data-who="${p.name}">${p.label || p.name}<small>${use[p.name] || p.model || ''}${p.running || p.queued ? ` · ${p.running || 0} / ${p.cap || 0} 在跑${p.queued ? `，${p.queued} 个排队` : ''}` : ''}</small></div>`)}
    </div></div>
  ${budgetModeFields(false)}
  <div class="f"><label for="nn">补充说明（可选，接在任务说明后面交给 agent）</label><textarea id="nn" placeholder="这次要它做什么不一样的"></textarea></div>
  ${DISPATCH_HINT}
  ${err()}
  <div class="btnrow" style="justify-content:flex-end"><button type="button" class="btn" data-act="close-ov">取消</button><button type="button" class="btn pri" data-act="do-dispatch"${dis}>派发</button></div>
  ${roNote()}
</form>`;
}

// ---- ＋ 关联 / ＋ 添加 (a document page) ------------------------------------------------------------
export function docFormView(target) {
  const [kind, id] = target.split(':');
  const owner = kind === 'issue' ? issueById(id) : projectById(id);
  const name = owner ? (kind === 'issue' ? owner.title : projectName(owner)) : '';
  return html`<form class="dlg" role="dialog" aria-modal="true" aria-label="关联文档" data-form="doc" data-target="${target}" novalidate>
  <h2>${kind === 'issue' ? '关联文档到任务' : '给需求添加文档'}</h2>
  ${name ? html`<div class="hint" style="margin-bottom:12px">${name}</div>` : ''}
  <div class="f"><label for="dt">标题</label><input id="dt" placeholder="例如：Catalog 卡片窄屏两行" autocomplete="off"></div>
  <div class="two">
    <div class="f"><label for="dk">类型</label><select id="dk">${['design', 'spec', 'report', 'note'].map((k) => html`<option value="${k}">${DOC_KIND[k]}</option>`)}</select></div>
    <div class="f"><label for="dp">本机文件（绝对路径，.html 或 .md）</label><input id="dp" class="mono" placeholder="/Users/你/…/index.html" autocomplete="off" spellcheck="false"></div>
  </div>
  <div class="hint">文件会复制一份到 Agent Hub，用只读端口 ${caps().content_port || 18801} 显示；.md 会转成网页。原文件之后再改，要重新关联一次。</div>
  ${err()}
  <div class="btnrow" style="justify-content:flex-end"><button type="button" class="btn" data-act="close-ov">取消</button><button type="button" class="btn pri" data-act="do-doc"${off()}>关联</button></div>
  ${roNote()}
</form>`;
}

// ---- 新建需求 -------------------------------------------------------------------------------------
export function projectFormView(then = '', prefill = '') {
  return html`<form class="dlg" role="dialog" aria-modal="true" aria-label="新建需求" data-form="project" data-then="${then}" novalidate>
  <h2>新建需求</h2>
  <div class="two">
    <div class="f"><label for="pt">名称</label><input id="pt" value="${prefill}" placeholder="例如：Catalog 窄屏修复" autocomplete="off"></div>
    <div class="f"><label for="pk">单号（可选）</label><input id="pk" placeholder="例如：ACME-2001" autocomplete="off"></div>
  </div>
  <div class="hint">手动建的需求默认置顶。${then ? '建好后这个任务会放进去，并记成"手动固定"。' : ''}</div>
  ${err()}
  <div class="btnrow" style="justify-content:flex-end"><button type="button" class="btn" data-act="close-ov">取消</button><button type="button" class="btn pri" data-act="do-project"${off()}>创建</button></div>
  ${roNote()}
</form>`;
}

// ---- popover: pick a requirement / column / move target / doc link --------------------------------
export const pop = { kind: '', ctx: {}, q: '', sel: 0, items: [] };

const POP_TITLE = { project: '放进需求', column: '放到哪一列', move: '把这个对话移到', doclink: '关联到' };

function swatch(p) {
  return html`<i class="sw" style="background:${cssColor(p ? p.color : '#738496')}"></i>`;
}

function popItems() {
  const { kind, ctx } = pop;
  const ql = pop.q.trim().toLowerCase();
  const has = (...xs) => !ql || xs.filter(Boolean).join(' ').toLowerCase().includes(ql);
  const ps = projects().filter((p) => !p.archived);
  const groups = [];
  if (kind === 'project') {
    const i = issueById(ctx.issueId);
    const cur = i ? i.project_id : null;
    const locked = !!(i && i.membership && i.membership.locked);
    groups.push(['需求', ps.filter((p) => has(p.key, p.title)).map((p) => ({ v: p.id, label: projectName(p), icon: swatch(p), s: p.id === cur ? '当前' : '' }))]);
    const more = [];
    if (has('未归类')) more.push({ v: 'inbox', label: '未归类', icon: swatch(null), s: !cur ? '当前' : '' });
    if (locked && has('跟随自动')) more.push({ v: 'release', label: '跟随自动（取消手动固定）', icon: '' });
    more.push({ v: 'new', label: '＋ 新建需求…', icon: '' });
    groups.push(['', more]);
  } else if (kind === 'column') {
    const i = issueById(ctx.issueId);
    const manual = i && i.column_source === 'manual';
    groups.push(['', [{ v: 'auto', label: '跟随自动', s: !manual ? '当前' : '' }, ...COLS.map(([id, l]) => ({ v: id, label: l, s: manual && i.column === id ? '当前' : '' }))]]);
  } else if (kind === 'move' || kind === 'doclink') {
    const self = ctx.issueId;
    const iss = issues().filter((i) => !i.archived && i.id !== self && has(i.title, i.key));
    const pj = ps.filter((p) => has(p.key, p.title)).map((p) => ({ v: 'project:' + p.id, label: projectName(p), icon: swatch(p) }));
    const it = iss.slice(0, ql ? 12 : 6).map((i) => ({ v: 'issue:' + i.id, label: i.title, s: i.key || colLabel(i.column) }));
    if (kind === 'move') {
      groups.push(['需求', pj]);
      groups.push(['任务', it]);
      const more = [];
      if (has('未归类')) more.push({ v: 'inbox', label: '未归类', icon: swatch(null) });
      if (has('恢复自动')) more.push({ v: 'release', label: '恢复自动（按规则重新分组）' });
      groups.push(['', more]);
    } else {
      groups.push(['任务', it]);
      groups.push(['需求', pj]);
    }
  }
  const out = groups.filter(([, xs]) => xs.length);
  pop.items = out.flatMap(([, xs]) => xs);
  if (pop.sel >= pop.items.length) pop.sel = Math.max(0, pop.items.length - 1);
  return out;
}

export function popList() {
  let n = -1;
  const groups = popItems();
  if (!pop.items.length) return html`<div class="gh">没有匹配的</div>`;
  return html`${groups.map(([label, xs]) => html`<div class="g">${label ? html`<div class="gh">${label}</div>` : ''}${xs.map((x) => {
    n += 1;
    return html`<button type="button" class="it${n === pop.sel ? ' on' : ''}" data-popi="${n}" role="option" aria-selected="${n === pop.sel}">${x.icon || ''}<span class="itt">${x.label}</span>${x.s ? html`<span class="s">${x.s}</span>` : ''}</button>`;
  })}</div>`)}`;
}

export function popView() {
  const search = pop.kind !== 'column';
  return html`<div class="pop-h">${POP_TITLE[pop.kind] || '选择'}</div>${search ? html`<input class="pop-q" data-keep="pop" value="${pop.q}" placeholder="筛选" aria-label="筛选" autocomplete="off">` : ''}<div class="pop-list" role="listbox">${popList()}</div>`;
}
