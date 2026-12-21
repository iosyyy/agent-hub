// Phase-2 dialogs and the pick-one popover. Every dialog reuses the draft's .dlg / .f / .two / .opts / .hint
// pieces (design/board-v2.html screen 6); the popover reuses the ⌘K rows (.pal .gh / .it) on a bell-like surface.
import { html, cssColor } from '../html.js';
import { colLabel, COLS, DOC_KIND } from '../util.js';
import {
  state, projects, projectById, projectName, issueById, issues, caps, canWrite, canDispatch, RO_TITLE, profiles,
  freeProfile, profileByName,
} from '../store.js';

const FALLBACK_REPOS = [];
const NO_PATH = 'This repo was not found on this machine';
export const NO_DISPATCH = 'No repo or runner found on this machine; dispatching is not possible for now';

const roNote = () => (canWrite() ? '' : html`<div class="phase2note">${RO_TITLE}</div>`);
const err = () => html`<div class="formerr" role="alert" data-err></div>`;
const off = (extra = '') => (canWrite() ? '' : html` disabled title="${RO_TITLE}"${extra}`);

function repoList() {
  const rs = caps().repos;
  return Array.isArray(rs) && rs.length ? rs : FALLBACK_REPOS;
}

function freeSmall() {
  const { p, free } = freeProfile();
  if (!p) return 'No profile is available right now';
  return free ? `Now ${p.label || p.name} (${p.running || 0} / ${p.cap || 0} running)` : `All busy; queued for ${p.label || p.name}`;
}

function budgetModeFields(dim) {
  const c = caps();
  const modes = Array.isArray(c.permission_modes) && c.permission_modes.length ? c.permission_modes : ['default', 'acceptEdits', 'plan'];
  const def = c.default_permission_mode || 'acceptEdits';
  const budget = c.default_budget_usd ?? 3;
  return html`<div class="two runopts"${dim ? html` style="opacity:.5"` : ''}>
    <div class="f"><label for="nb">Budget cap for this run (dollars, required)</label><input id="nb" inputmode="decimal" value="${budget}" placeholder="default ${budget}"></div>
    <div class="f"><label for="nm">Permission mode</label><select id="nm">${modes.map((m) => html`<option value="${m}"${m === def ? ' selected' : ''}>${m}</option>`)}</select></div>
  </div>`;
}

const DISPATCH_HINT = html`<div class="hint">After dispatch: a worktree is made from the latest origin/main and the agent works in it; one code-writing task per repo at a time; when done it only opens a draft PR, <b>never merges automatically</b>."A free profile"= that model still has a free slot; it does not push the task into an existing conversation.</div>`;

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
  return html`<form class="dlg" role="dialog" aria-modal="true" aria-label="New task" data-form="new" novalidate>
  <h2>New task</h2>
  <div class="f"><label for="nt">Title</label><input id="nt" value="${prefill}" placeholder="One sentence on what to do" autocomplete="off"></div>
  <div class="f"><label for="nd">Task description (handed to the agent as written)</label><textarea id="nd" placeholder="Background, acceptance criteria, screenshots or reports to attach"></textarea></div>
  <div class="two">
    <div class="f"><label for="np">Requirement</label><select id="np" data-newproj>${cur ? html`<option value="${cur.id}" selected>${projectName(cur)} (detected)</option>` : ''}${ps.filter((p) => p !== cur).map((p) => html`<option value="${p.id}">${projectName(p)}</option>`)}<option value=""${cur ? '' : ' selected'}>Unsorted</option><option value="__new">+ New requirement…</option></select></div>
    <div class="f"><label for="nr">Repo</label><select id="nr">${repos.map((x) => html`<option value="${x.name}"${x.path === null ? html` disabled title="${NO_PATH}"` : ''}${x === firstOk ? ' selected' : ''}>${x.name}${x === guess ? ' (from the requirement)' : ''}${x.path === null ? ' (not on this machine)' : ''}</option>`)}</select></div>
  </div>
  <div class="f" data-newproj-f hidden><label for="npn">New requirement name</label><input id="npn" placeholder="e.g. Catalog narrow-screen fix" autocomplete="off"></div>
  <div class="f"><label>Who does it</label>
    <div class="opts" role="radiogroup" aria-label="Who does it">
      <div class="opt on" role="radio" aria-checked="true" tabindex="0" data-who="todo">Just create the task, do not dispatch yet<small>Put in "To do"; dispatch later or do it yourself</small></div>
      <div class="opt" role="radio" aria-checked="false" tabindex="0" data-who="free">Send to a free profile<small>${freeSmall()}</small></div>
      <div class="opt" role="radio" aria-checked="false" tabindex="0" data-who="opus">${/^Claude/.test(opus) ? opus : 'Claude ' + opus}<small>Design, cross-repo, hard problems</small></div>
      <div class="opt" role="radio" aria-checked="false" tabindex="0" data-who="codex">${label('codex', 'Codex gpt-6.3')}<small>Parallel slices, re-checks</small></div>
    </div></div>
  ${budgetModeFields(true)}
  ${DISPATCH_HINT}
  ${err()}
  <div class="btnrow" style="justify-content:flex-end"><button type="button" class="btn" data-act="close-ov">Cancel</button><button type="button" class="btn" data-act="create-todo"${off()}>Just create</button><button type="button" class="btn pri" data-act="create-dispatch"${dis}>Create and dispatch</button></div>
  ${roNote()}
</form>`;
}

// ---- + Dispatch another ----------------------------------------------------------------------------
export function dispatchView(issueId) {
  const i = issueById(issueId);
  const ps = profiles();
  const dis = canDispatch() ? '' : html` disabled title="${canWrite() ? NO_DISPATCH : RO_TITLE}"`;
  const use = { opus: 'Design, cross-repo, hard problems', sonnet: 'Small fixes, reviews', codex: 'Parallel slices, re-checks' };
  return html`<form class="dlg" role="dialog" aria-modal="true" aria-label="Dispatch another" data-form="dispatch" data-issue-id="${issueId}" novalidate>
  <h2>Dispatch another</h2>
  <div class="hint" style="margin-bottom:12px">${i ? i.title : 'This task'}${i && i.repo ? ` · ${i.repo}` : ''}</div>
  <div class="f"><label>Who does it</label>
    <div class="opts" role="radiogroup" aria-label="Who does it">
      <div class="opt on" role="radio" aria-checked="true" tabindex="0" data-who="free">Send to a free profile<small>${freeSmall()}</small></div>
      ${ps.map((p) => html`<div class="opt" role="radio" aria-checked="false" tabindex="0" data-who="${p.name}">${p.label || p.name}<small>${use[p.name] || p.model || ''}${p.running || p.queued ? ` · ${p.running || 0} / ${p.cap || 0} running${p.queued ? `, ${p.queued} queued` : ''}` : ''}</small></div>`)}
    </div></div>
  ${budgetModeFields(false)}
  <div class="f"><label for="nn">More details (optional, appended to the task description for the agent)</label><textarea id="nn" placeholder="What it should do differently this time"></textarea></div>
  ${DISPATCH_HINT}
  ${err()}
  <div class="btnrow" style="justify-content:flex-end"><button type="button" class="btn" data-act="close-ov">Cancel</button><button type="button" class="btn pri" data-act="do-dispatch"${dis}>Dispatch</button></div>
  ${roNote()}
</form>`;
}

// ---- + Link / + Add (a document page) ------------------------------------------------------------
export function docFormView(target) {
  const [kind, id] = target.split(':');
  const owner = kind === 'issue' ? issueById(id) : projectById(id);
  const name = owner ? (kind === 'issue' ? owner.title : projectName(owner)) : '';
  return html`<form class="dlg" role="dialog" aria-modal="true" aria-label="Link a doc" data-form="doc" data-target="${target}" novalidate>
  <h2>${kind === 'issue' ? 'Link a doc to the task' : 'Add a doc to the requirement'}</h2>
  ${name ? html`<div class="hint" style="margin-bottom:12px">${name}</div>` : ''}
  <div class="f"><label for="dt">Title</label><input id="dt" placeholder="e.g. Catalog card on two lines when narrow" autocomplete="off"></div>
  <div class="two">
    <div class="f"><label for="dk">Type</label><select id="dk">${['design', 'spec', 'report', 'note'].map((k) => html`<option value="${k}">${DOC_KIND[k]}</option>`)}</select></div>
    <div class="f"><label for="dp">File on this machine (absolute path, .html or .md)</label><input id="dp" class="mono" placeholder="/Users/you/…/index.html" autocomplete="off" spellcheck="false"></div>
  </div>
  <div class="hint">The file is copied into Agent Hub and shown on the read-only port ${caps().content_port || 18801} ; .md becomes a web page. If the original changes later, link it again.</div>
  ${err()}
  <div class="btnrow" style="justify-content:flex-end"><button type="button" class="btn" data-act="close-ov">Cancel</button><button type="button" class="btn pri" data-act="do-doc"${off()}>Link</button></div>
  ${roNote()}
</form>`;
}

// ---- New requirement -------------------------------------------------------------------------------
export function projectFormView(then = '', prefill = '') {
  return html`<form class="dlg" role="dialog" aria-modal="true" aria-label="New requirement" data-form="project" data-then="${then}" novalidate>
  <h2>New requirement</h2>
  <div class="two">
    <div class="f"><label for="pt">Name</label><input id="pt" value="${prefill}" placeholder="e.g. Catalog narrow-screen fix" autocomplete="off"></div>
    <div class="f"><label for="pk">Ticket (optional)</label><input id="pk" placeholder="e.g. ACME-2001" autocomplete="off"></div>
  </div>
  <div class="hint">A requirement made by hand is pinned by default. ${then ? 'Once made, this task goes into it and is marked "pinned by hand".' : ''}</div>
  ${err()}
  <div class="btnrow" style="justify-content:flex-end"><button type="button" class="btn" data-act="close-ov">Cancel</button><button type="button" class="btn pri" data-act="do-project"${off()}>Create</button></div>
  ${roNote()}
</form>`;
}

// ---- popover: pick a requirement / column / move target / doc link --------------------------------
export const pop = { kind: '', ctx: {}, q: '', sel: 0, items: [] };

const POP_TITLE = { project: 'Put in a requirement', column: 'Move to column', move: 'Move this conversation to', doclink: 'Link to' };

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
    groups.push(['Requirement', ps.filter((p) => has(p.key, p.title)).map((p) => ({ v: p.id, label: projectName(p), icon: swatch(p), s: p.id === cur ? 'current' : '' }))]);
    const more = [];
    if (has('Unsorted')) more.push({ v: 'inbox', label: 'Unsorted', icon: swatch(null), s: !cur ? 'current' : '' });
    if (locked && has('Automatic')) more.push({ v: 'release', label: 'Automatic (unpin)', icon: '' });
    more.push({ v: 'new', label: '+ New requirement…', icon: '' });
    groups.push(['', more]);
  } else if (kind === 'column') {
    const i = issueById(ctx.issueId);
    const manual = i && i.column_source === 'manual';
    groups.push(['', [{ v: 'auto', label: 'Automatic', s: !manual ? 'current' : '' }, ...COLS.map(([id, l]) => ({ v: id, label: l, s: manual && i.column === id ? 'current' : '' }))]]);
  } else if (kind === 'move' || kind === 'doclink') {
    const self = ctx.issueId;
    const iss = issues().filter((i) => !i.archived && i.id !== self && has(i.title, i.key));
    const pj = ps.filter((p) => has(p.key, p.title)).map((p) => ({ v: 'project:' + p.id, label: projectName(p), icon: swatch(p) }));
    const it = iss.slice(0, ql ? 12 : 6).map((i) => ({ v: 'issue:' + i.id, label: i.title, s: i.key || colLabel(i.column) }));
    if (kind === 'move') {
      groups.push(['Requirement', pj]);
      groups.push(['Tasks', it]);
      const more = [];
      if (has('Unsorted')) more.push({ v: 'inbox', label: 'Unsorted', icon: swatch(null) });
      if (has('Back to automatic')) more.push({ v: 'release', label: 'Back to automatic (group by the rules again)' });
      groups.push(['', more]);
    } else {
      groups.push(['Tasks', it]);
      groups.push(['Requirement', pj]);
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
  if (!pop.items.length) return html`<div class="gh">No matches</div>`;
  return html`${groups.map(([label, xs]) => html`<div class="g">${label ? html`<div class="gh">${label}</div>` : ''}${xs.map((x) => {
    n += 1;
    return html`<button type="button" class="it${n === pop.sel ? ' on' : ''}" data-popi="${n}" role="option" aria-selected="${n === pop.sel}">${x.icon || ''}<span class="itt">${x.label}</span>${x.s ? html`<span class="s">${x.s}</span>` : ''}</button>`;
  })}</div>`)}`;
}

export function popView() {
  const search = pop.kind !== 'column';
  return html`<div class="pop-h">${POP_TITLE[pop.kind] || 'Choose'}</div>${search ? html`<input class="pop-q" data-keep="pop" value="${pop.q}" placeholder="Filter" aria-label="Filter" autocomplete="off">` : ''}<div class="pop-list" role="listbox">${popList()}</div>`;
}
