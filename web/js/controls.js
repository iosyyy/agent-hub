// Phase-2 write actions: every button, dialog, popover, drag and keyboard move that changes something.
// Views only render data-act attributes; this module turns them into api() calls (docs/api-v2.md).
import { api, toast, ApiError } from './api.js';
import { COLS, colLabel } from './util.js';
import {
  state, issueById, projectById, patchLocal, refresh, go, canWrite, freeProfile, issues, RO_TITLE,
} from './store.js';
import { newTaskView, dispatchView, docFormView, projectFormView, pop, popView, popList } from './views/forms.js';

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];

let ui = null; // { openOverlay, closeOverlays }
export function initControls(hooks) {
  ui = hooks;
}

// ---- small helpers -------------------------------------------------------------------------------
const enc = encodeURIComponent;
function formErr(form, msg) {
  const el = $('[data-err]', form);
  if (el) el.textContent = msg || '';
  return !msg;
}
async function busy(form, fn) {
  const bs = $$('.btnrow .btn', form).filter((b) => !b.disabled);
  bs.forEach((b) => (b.disabled = true));
  try {
    await fn();
  } catch (e) {
    if (!(e instanceof ApiError)) toast(String(e.message || e), 'err');
    else formErr(form, e.message);
  } finally {
    bs.forEach((b) => b.isConnected && (b.disabled = false));
  }
}
function budgetOf(form) {
  const raw = ($('#nb', form) || {}).value || '';
  const v = Number(String(raw).trim().replace(/^\$/, ''));
  if (!raw.trim() || !Number.isFinite(v) || v <= 0) return null;
  return v;
}
const whoOf = (form) => ($('.opt.on', form) || {}).dataset?.who || '';
const profileFor = (who) => (who === 'free' ? (freeProfile().p || {}).name : who);
const runText = (run) => (run && run.state === 'queued' ? 'Queued, waiting for a free profile' : 'Dispatched; the agent is starting');

function updateIssue(id, body, local) {
  if (local) patchLocal((b) => {
    const i = b.issues.find((x) => x.id === id);
    if (i) local(i);
  });
  return api('PATCH', '/api/v2/issues/' + enc(id), body);
}

export async function moveIssue(id, col) {
  const i = issueById(id);
  if (!i || !canWrite()) return;
  if (i.column === col && i.column_source === 'manual') return;
  await updateIssue(id, { column: col }, (x) => {
    x.column = col;
    x.column_source = 'manual';
  }).then(() => toast(`Moved by hand to "${colLabel(col)}"`)).catch(() => {});
}

// ---- dialogs -------------------------------------------------------------------------------------
export function openNewTask(title = '') {
  ui.openOverlay('new', { view: newTaskView(title), focus: '#nt' });
}
function openDialog(view, focus) {
  ui.openOverlay('dlg', { view, focus });
}

async function createIssue(form, then) {
  const title = $('#nt', form).value.trim();
  const body = $('#nd', form).value.trim();
  const projSel = $('#np', form).value;
  const newName = ($('#npn', form) || {}).value?.trim() || '';
  const repoSel = $('#nr', form);
  const opt = repoSel.selectedOptions[0];
  const who = whoOf(form);
  if (!formErr(form, !title ? 'The title cannot be empty' : '')) return $('#nt', form).focus();
  if (projSel === '__new' && !newName) return formErr(form, 'The new requirement needs a name'), $('#npn', form).focus();
  const req = { title, then };
  if (body) req.body = body;
  if (repoSel.value) req.repo = repoSel.value;
  if (then === 'dispatch') {
    if (who === 'todo') return formErr(form, 'Pick a profile under "Who does it" to dispatch; to skip dispatching, click "Just create"');
    if (opt && opt.disabled) return formErr(form, 'This repo was not found on this machine; cannot dispatch');
    const budget = budgetOf(form);
    if (budget === null) return formErr(form, 'The budget cap must be a number greater than 0 (dollars)'), $('#nb', form).focus();
    const profile = profileFor(who);
    if (!profile) return formErr(form, 'No profile is available right now');
    Object.assign(req, { profile, budget_usd: budget, permission_mode: $('#nm', form).value });
  }
  await busy(form, async () => {
    let pid = projSel && projSel !== '__new' ? projSel : '';
    if (projSel === '__new') {
      const pj = await api('POST', '/api/v2/projects', { title: newName });
      pid = pj.project_id;
    }
    if (pid) req.project_id = pid;
    const j = await api('POST', '/api/v2/issues', req);
    ui.closeOverlays(false);
    toast(then === 'dispatch' ? `Created; ${runText(j.run)}` : 'Task created, put in "To do"');
    if (j.issue_id) {
      state.focusId = j.issue_id;
      go('#/i/' + enc(j.issue_id));
    }
  });
}

async function doDispatch(form) {
  const id = form.dataset.issueId;
  const budget = budgetOf(form);
  if (budget === null) return formErr(form, 'The budget cap must be a number greater than 0 (dollars)'), $('#nb', form).focus();
  const profile = profileFor(whoOf(form));
  if (!profile) return formErr(form, 'No profile is available right now');
  const req = { profile, budget_usd: budget, permission_mode: $('#nm', form).value };
  const note = $('#nn', form).value.trim();
  if (note) req.note = note;
  await busy(form, async () => {
    const j = await api('POST', `/api/v2/issues/${enc(id)}/dispatch`, req);
    ui.closeOverlays();
    toast(runText(j.run));
  });
}

async function doDoc(form) {
  const title = $('#dt', form).value.trim();
  const kind = $('#dk', form).value;
  const path = $('#dp', form).value.trim();
  if (!title) return formErr(form, 'The title cannot be empty'), $('#dt', form).focus();
  if (!path) return formErr(form, 'Give the absolute path of a file on this machine'), $('#dp', form).focus();
  if (!path.startsWith('/') && !/^~\//.test(path)) return formErr(form, 'Use an absolute path starting with /'), $('#dp', form).focus();
  if (!/\.(html?|md|markdown)$/i.test(path)) return formErr(form, 'Only .html or .md files are supported'), $('#dp', form).focus();
  const [tk, tid] = form.dataset.target.split(':');
  const req = { title, kind, path, format: /\.(md|markdown)$/i.test(path) ? 'md' : 'html' };
  req[tk === 'issue' ? 'issue_id' : 'project_id'] = tid;
  await busy(form, async () => {
    await api('POST', '/api/v2/docs', req);
    ui.closeOverlays();
    toast(`Linked doc: ${title}`);
  });
}

async function doProject(form) {
  const title = $('#pt', form).value.trim();
  const key = $('#pk', form).value.trim();
  if (!title) return formErr(form, 'The name cannot be empty'), $('#pt', form).focus();
  if (key && !/^[A-Za-z][A-Za-z0-9]*-\d+$/.test(key)) return formErr(form, 'A ticket key looks like ACME-2001'), $('#pk', form).focus();
  const then = form.dataset.then || '';
  await busy(form, async () => {
    const j = await api('POST', '/api/v2/projects', key ? { title, key } : { title });
    const m = /^issue:(.+)$/.exec(then);
    if (m && j.project_id) await api('PATCH', '/api/v2/issues/' + enc(m[1]), { project_id: j.project_id });
    ui.closeOverlays(false);
    toast(m ? `Created requirement "${title}"; the task is in it` : `Created requirement "${title}"`);
    if (!m && j.project_id) go('#/p/' + enc(j.project_id));
  });
}

// ---- popover -------------------------------------------------------------------------------------
function openPop(kind, ctx, anchor) {
  pop.kind = kind;
  pop.ctx = ctx;
  pop.q = '';
  pop.sel = 0;
  ui.openOverlay('pop', { view: popView(), anchor });
}
export function renderPopList() {
  const box = $('#ov-pop .pop-list');
  if (!box) return;
  ui.mountList(box, popList());
  const on = $('#ov-pop .it.on');
  if (on) on.scrollIntoView({ block: 'nearest' });
}

async function pickPop(n) {
  const x = pop.items[n];
  if (!x) return;
  const { kind, ctx } = pop;
  const v = x.v;
  ui.closeOverlays();
  try {
    if (kind === 'project') {
      if (v === 'new') return openDialog(projectFormView('issue:' + ctx.issueId), '#pt');
      const pid = v === 'release' ? null : v;
      await updateIssue(ctx.issueId, { project_id: pid }, (i) => {
        if (v === 'release') return;
        i.project_id = v === 'inbox' ? null : v;
        i.membership = { ...(i.membership || {}), locked: true, source: 'manual' };
      });
      toast(v === 'release' ? 'Unpinned; grouped by the rules again' : v === 'inbox' ? 'Moved back to Unsorted (pinned by hand)' : `Put in "${x.label}" (pinned by hand)`);
    } else if (kind === 'column') {
      const col = v === 'auto' ? null : v;
      await updateIssue(ctx.issueId, { column: col }, (i) => {
        if (col) {
          i.column = col;
          i.column_source = 'manual';
        } else i.column_source = 'derived';
      });
      toast(col ? `Moved by hand to "${colLabel(col)}"` : 'Back to automatic: the state decides the column');
    } else if (kind === 'move') {
      const target = v === 'release' ? null : v;
      await api('POST', '/api/v2/sessions/move', { session: ctx.session, target });
      toast(target ? `Moved this conversation to "${x.label}"` : 'Back to automatic grouping');
    } else if (kind === 'doclink') {
      const [k, id] = v.split(':');
      await api('POST', `/api/v2/docs/${enc(ctx.docId)}/link`, k === 'issue' ? { issue_id: id } : { project_id: id });
      delete state.docs[ctx.docId];
      toast(`Linked to "${x.label}"`);
      refresh();
    }
  } catch (e) {
    /* api() already showed the error */
  }
}

// ---- run log -------------------------------------------------------------------------------------
const LOG_MS = 3000;
function runById(id) {
  for (const i of issues()) for (const w of i.workspaces) if (w.run && w.run.id === id) return w.run;
  return null;
}
async function fetchLog(id) {
  const L = state.logs[id];
  if (!L || L.loading) return;
  L.loading = true;
  try {
    const j = await api('GET', `/api/v2/runs/${enc(id)}?tail=200`);
    if (!state.logs[id]) return;
    const box = $(`[data-log="${CSS.escape(id)}"]`);
    const atEnd = !box || box.scrollTop + box.clientHeight >= box.scrollHeight - 8;
    L.log = Array.isArray(j.log) ? j.log : [];
    L.error = '';
    if (j.run) L.run = j.run;
    refresh();
    if (atEnd) {
      const b2 = $(`[data-log="${CSS.escape(id)}"]`);
      if (b2) b2.scrollTop = b2.scrollHeight;
    }
  } catch (e) {
    if (state.logs[id]) {
      L.error = String(e.message || e);
      refresh();
    }
  } finally {
    L.loading = false;
  }
  const run = (state.logs[id] && state.logs[id].run) || runById(id);
  if (state.logs[id] && run && (run.state === 'running' || run.state === 'queued')) {
    clearTimeout(L.timer);
    L.timer = setTimeout(() => !document.hidden ? fetchLog(id) : (L.timer = setTimeout(() => fetchLog(id), LOG_MS)), LOG_MS);
  }
}
function toggleLog(id) {
  const L = state.logs[id];
  if (L) {
    clearTimeout(L.timer);
    delete state.logs[id];
    refresh();
    return;
  }
  if (state.fixture) {
    state.logs[id] = { log: null, error: 'Sample data has no run log (connect to the Agent Hub service)' };
    refresh();
    return;
  }
  state.logs[id] = { log: null, error: '' };
  refresh();
  fetchLog(id);
}
// Close logs of runs that are no longer on screen (panel closed / another issue).
export function pruneLogs() {
  for (const id of Object.keys(state.logs)) {
    if (!$(`[data-run="${CSS.escape(id)}"][data-act="log"]`)) {
      clearTimeout(state.logs[id].timer);
      delete state.logs[id];
    }
  }
}

// ---- clicks --------------------------------------------------------------------------------------
// Returns true when the click was a phase-2 action.
export function handleClick(e) {
  const t = e.target;
  const pi = t.closest('[data-popi]');
  if (pi) {
    pickPop(Number(pi.dataset.popi));
    return true;
  }
  const act = t.closest('[data-act]');
  if (!act || act.disabled) return false;
  const a = act.dataset.act;
  const id = act.dataset.id;
  const form = act.closest('form');
  const run = act.dataset.run;
  switch (a) {
    case 'create-todo':
      createIssue(form, 'todo');
      return true;
    case 'create-dispatch':
      createIssue(form, 'dispatch');
      return true;
    case 'do-dispatch':
      doDispatch(form);
      return true;
    case 'do-doc':
      doDoc(form);
      return true;
    case 'do-project':
      doProject(form);
      return true;
    case 'dispatch':
      openDialog(dispatchView(id));
      return true;
    case 'doc-new':
      openDialog(docFormView(act.dataset.target), '#dt');
      return true;
    case 'new-project':
      openDialog(projectFormView(act.dataset.then || ''), '#pt');
      return true;
    case 'pop-project':
      openPop('project', { issueId: id }, act);
      return true;
    case 'pop-column':
      openPop('column', { issueId: id }, act);
      return true;
    case 'pop-move':
      openPop('move', { issueId: id, session: act.dataset.session }, act);
      return true;
    case 'pop-doclink':
      openPop('doclink', { docId: act.dataset.doc }, act);
      return true;
    case 'col-auto':
      e.stopPropagation();
      updateIssue(id, { column: null }, (i) => (i.column_source = 'derived'))
        .then(() => toast('Back to automatic: the state decides the column'))
        .catch(() => {});
      return true;
    case 'archive': {
      const on = act.dataset.on === '1';
      updateIssue(id, { archived: on }, (i) => (i.archived = on))
        .then(() => toast(on ? 'Archived ("Show archived" brings it back)' : 'Unarchived'))
        .catch(() => {});
      return true;
    }
    case 'keep-inbox':
      updateIssue(id, { project_id: 'inbox' }, (i) => (i.membership = { ...(i.membership || {}), locked: true, source: 'manual' }))
        .then(() => toast('Kept in Unsorted (pinned by hand)'))
        .catch(() => {});
      return true;
    case 'accept': {
      const pid = act.dataset.proj;
      const p = projectById(pid);
      patchLocal((b) => {
        const i = b.issues.find((x) => x.id === id);
        if (i) i.project_id = pid;
      });
      api('POST', '/api/v2/inbox/accept', { issue_id: id, project_id: pid })
        .then(() => toast(`Filed under "${p ? p.title : pid}" (pinned by hand)`))
        .catch(() => {});
      return true;
    }
    case 'stop':
      if (!run) return true;
      api('POST', `/api/v2/runs/${enc(run)}/stop`, {}).then(() => toast('Stopped')).catch(() => {});
      return true;
    case 'send': {
      const key = 'msg-' + run;
      const text = (state.drafts[key] || '').trim();
      if (!text) {
        toast('Write something first', 'err');
        const ta = $(`[data-draft="${CSS.escape(key)}"]`);
        if (ta) ta.focus();
        return true;
      }
      act.disabled = true;
      api('POST', `/api/v2/runs/${enc(run)}/message`, { text })
        .then(() => {
          delete state.drafts[key];
          toast('Sent to the agent; it will carry on');
          refresh();
        })
        .catch(() => {})
        .finally(() => act.isConnected && (act.disabled = false));
      return true;
    }
    case 'focus-msg': {
      const ta = run && $(`[data-draft="msg-${CSS.escape(run)}"]`);
      if (ta) {
        ta.scrollIntoView({ block: 'center' });
        ta.focus();
      }
      return true;
    }
    case 'log':
      toggleLog(run);
      return true;
    case 'pin': {
      const on = act.dataset.on === '1';
      patchLocal((b) => {
        const p = b.projects.find((x) => x.id === id);
        if (p) p.pinned = on;
      });
      api('PATCH', '/api/v2/projects/' + enc(id), { pinned: on }).then(() => toast(on ? 'Pinned' : 'Unpinned')).catch(() => {});
      return true;
    }
    case 'proj-archive': {
      const on = act.dataset.on === '1';
      api('PATCH', '/api/v2/projects/' + enc(id), { archived: on }).then(() => toast(on ? 'Archived this requirement' : 'Unarchived')).catch(() => {});
      return true;
    }
    case 'rename': {
      const p = projectById(id);
      state.renaming = id;
      state.drafts['rename-' + id] = p ? p.title : '';
      refresh();
      const inp = $(`[data-draft="rename-${CSS.escape(id)}"]`);
      if (inp) {
        inp.focus();
        inp.select();
      }
      return true;
    }
    case 'rename-cancel':
      state.renaming = '';
      refresh();
      return true;
    case 'rename-save':
      saveRename(id);
      return true;
    default:
      return false;
  }
}

async function saveRename(id) {
  const key = 'rename-' + id;
  const title = (state.drafts[key] || '').trim();
  if (!title) return toast('The name cannot be empty', 'err');
  const p = projectById(id);
  if (p && title === p.title) {
    state.renaming = '';
    return refresh();
  }
  try {
    await api('PATCH', '/api/v2/projects/' + enc(id), { title });
    state.renaming = '';
    delete state.drafts[key];
    toast('Renamed');
    refresh();
  } catch (e) {
    /* toast shown */
  }
}

// ---- inputs and keys -----------------------------------------------------------------------------
export function handleInput(e) {
  const t = e.target;
  if (t.dataset && t.dataset.draft) {
    state.drafts[t.dataset.draft] = t.value;
    return true;
  }
  if (t.matches('#ov-pop .pop-q')) {
    pop.q = t.value;
    pop.sel = 0;
    renderPopList();
    return true;
  }
  return false;
}

export function handleChange(e) {
  const t = e.target;
  if (t.matches('#np[data-newproj]')) {
    const f = $('[data-newproj-f]', t.form);
    f.hidden = t.value !== '__new';
    if (!f.hidden) $('#npn', f).focus();
    return true;
  }
  return false;
}

// Keys while the popover is open; inline editors; card moves. Returns true when handled.
export function handleKey(e) {
  const k = e.key;
  const t = e.target;
  if ($('#ov-pop.on')) {
    if (k === 'ArrowDown' || k === 'ArrowUp') {
      e.preventDefault();
      const n = pop.items.length;
      if (n) pop.sel = (pop.sel + (k === 'ArrowDown' ? 1 : -1) + n) % n;
      renderPopList();
      return true;
    }
    if (k === 'Enter' && t.matches('.pop-q')) {
      e.preventDefault();
      pickPop(pop.sel);
      return true;
    }
    return false;
  }
  if (t.dataset && t.dataset.draft && t.dataset.draft.startsWith('rename-')) {
    if (k === 'Enter') {
      e.preventDefault();
      saveRename(t.dataset.draft.slice(7));
      return true;
    }
    if (k === 'Escape') {
      state.renaming = '';
      refresh();
      return true;
    }
  }
  if (t.dataset && t.dataset.draft && t.dataset.draft.startsWith('msg-') && k === 'Enter' && (e.metaKey || e.ctrlKey)) {
    e.preventDefault();
    const btn = $(`[data-act="send"][data-run="${CSS.escape(t.dataset.draft.slice(4))}"]`);
    if (btn) btn.click();
    return true;
  }
  if (e.shiftKey && (k === 'ArrowLeft' || k === 'ArrowRight') && t.dataset && t.dataset.issue && t.classList.contains('card')) {
    e.preventDefault();
    const i = issueById(t.dataset.issue);
    if (!i) return true;
    if (!canWrite()) {
      toast(RO_TITLE, 'err');
      return true;
    }
    const n = COLS.findIndex(([c]) => c === i.column);
    const to = COLS[n + (k === 'ArrowRight' ? 1 : -1)];
    if (to) moveIssue(i.id, to[0]);
    return true;
  }
  return false;
}

// ---- drag a card to another column ---------------------------------------------------------------
export function setupDrag(root) {
  let dragId = '';
  root.addEventListener('dragstart', (e) => {
    const c = e.target.closest && e.target.closest('.card[draggable="true"]');
    if (!c) return;
    dragId = c.dataset.issue;
    state.dragging = true;
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', dragId);
    c.classList.add('dragging');
  });
  root.addEventListener('dragover', (e) => {
    const col = dragId && e.target.closest('.col[data-col]');
    if (!col) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    $$('.col.drop', root).forEach((x) => x !== col && x.classList.remove('drop'));
    col.classList.add('drop');
  });
  root.addEventListener('dragleave', (e) => {
    const col = e.target.closest && e.target.closest('.col[data-col]');
    if (col && !col.contains(e.relatedTarget)) col.classList.remove('drop');
  });
  root.addEventListener('drop', (e) => {
    const col = dragId && e.target.closest('.col[data-col]');
    if (!col) return;
    e.preventDefault();
    const id = dragId;
    end();
    moveIssue(id, col.dataset.col);
  });
  root.addEventListener('dragend', end);
  function end() {
    dragId = '';
    $$('.col.drop, .card.dragging', root).forEach((x) => x.classList.remove('drop', 'dragging'));
    if (state.dragging) {
      state.dragging = false;
      refresh();
    }
  }
}
