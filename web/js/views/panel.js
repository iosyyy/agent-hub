import { html, safeUrl, pct } from '../html.js';
import {
  avatar, typeIcon, colLabel, ciOf, prLabel, prStatusText, stepColor, kfmt, ctxColor, WS_KIND, RUN_STATE, RUN_COLOR, money,
} from '../util.js';
import { state, projectById, projectName, issuePrs, canWrite, canDispatch, RO_TITLE, hubRun, profileByName } from '../store.js';
import { ctxBar } from './card.js';
import { NO_DISPATCH } from './forms.js';

// The marker a run's last report starts with when it needs the user: English, or the Chinese runner prompt's word
// (written as escapes; the words themselves live in agent_hub/locale_zh_matchers.py).
const NEEDS_RX = /^(?:needs you|\u9700\u8981\u4f60)\s*[:\uff1a]\s*/i;

// A write control: enabled only when the service is there (capabilities.write and not the fixture).
export function wbtn(label, attrs, cls = 'btn', disabledWhy = '') {
  const why = !canWrite() ? RO_TITLE : disabledWhy;
  return why
    ? html`<button type="button" class="${cls}" disabled title="${why}">${label}</button>`
    : html`<button type="button" class="${cls}" ${attrs}>${label}</button>`;
}

const MSG_STATES = ['done', 'failed', 'stopped'];
const canMessage = (w) => w.run && (MSG_STATES.includes(w.run.state) || w.state === 'waiting');
const sessionOf = (w) => `${w.source}:${w.native_id}`;

const LOG_KIND = { text: '', tool: 'Tool', result: 'Result', error: 'Error', system: 'System' };

function runLog(run) {
  const L = state.logs[run.id];
  if (!L) return '';
  if (L.error && !L.log) return html`<div class="runlog"><div class="lg error">${L.error}</div></div>`;
  if (!L.log) return html`<div class="runlog"><div class="lg system">Loading…</div></div>`;
  return html`<div class="runlog" data-scroll="log-${run.id}" data-log="${run.id}" tabindex="0" aria-label="Run log">${L.log.length ? L.log.map((x) => html`<div class="lg ${LOG_KIND[x.kind] === undefined ? 'text' : x.kind}">${LOG_KIND[x.kind] ? html`<b>${LOG_KIND[x.kind]}</b>` : ''}${x.text}</div>`) : html`<div class="lg system">No entries yet</div>`}${run.state === 'running' || run.state === 'queued' ? html`<div class="lg system">refreshes every 3 s</div>` : ''}</div>`;
}

function runBlock(w) {
  const r = w.run;
  const st = RUN_STATE[r.state] || r.state;
  const budget = Number(r.budget_usd) || 0;
  const v = budget ? (Number(r.cost_usd) || 0) / budget : 0;
  const draftKey = 'msg-' + r.id;
  const open = !!state.logs[r.id];
  return html`
    <div class="ctx">Cost<span class="b"><i style="width:${pct(v)}%;background:${ctxColor(v)}"></i></span>${money(r.cost_usd)} / ${budget ? money(budget) : 'no cap'}</div>
    ${r.state === 'failed' && r.error ? html`<div class="need ci-red">✗ ${r.error}</div>` : ''}
    ${w.state === 'waiting' && w.report ? html`<div class="need">✋ ${w.report.replace(NEEDS_RX, '')}</div>` : ''}
    <div><button type="button" class="link linkbtn" data-act="log" data-run="${r.id}" aria-expanded="${open}">${open ? 'Hide the run log' : 'Show the run log'}</button></div>
    ${open ? runLog(r) : ''}
    ${canMessage(w) ? html`<div class="msg"><textarea data-keep="${draftKey}" data-draft="${draftKey}" aria-label="Message the agent" placeholder="Keep going… the agent continues in the same worktree (${st})"${canWrite() ? '' : html` disabled title="${RO_TITLE}"`}>${state.drafts[draftKey] || ''}</textarea><div class="btnrow" style="margin-top:6px;justify-content:flex-end">${wbtn('Send', html`data-act="send" data-run="${r.id}"`, 'btn pri')}</div></div>` : ''}`;
}

function workspace(w, i, first) {
  const r = w.run;
  const kind = WS_KIND[w.source] || w.source;
  const where = [r ? r.worktree || w.worktree : w.worktree, r ? r.branch || w.branch : w.branch].filter(Boolean).join(' · ');
  const c = !r && first && i.context && i.context.window ? i.context : null;
  const prog = w.progress;
  const recent = prog && Array.isArray(prog.recent) ? prog.recent.slice(-3) : [];
  const purl = prog ? safeUrl(prog.url) : '';
  const model = w.model || (r && ((profileByName(r.profile) || {}).label || r.model)) || 'Unknown model';
  const stop = r && (r.state === 'running' || r.state === 'queued');
  const stateTag = r
    ? r.state === 'running'
      ? html`<span class="live"><i></i>running</span>`
      : html`<span class="tag" style="color:${RUN_COLOR[r.state] || 'var(--sec)'}">${RUN_STATE[r.state] || r.state}</span>`
    : w.live
      ? html`<span class="live"><i></i>running</span>`
      : '';
  return html`<div class="ws" data-ws="${w.id}"><div class="h">${avatar(model)}<b>${model} · ${kind}</b>${stateTag}${!r && i.state_guessed ? html`<span class="tag guess">State inferred</span>` : ''}<span class="grow"></span>${stop ? wbtn('Stop', html`data-act="stop" data-run="${r.id}"`, 'link linkbtn') : ''}${w.native_id ? wbtn('Move to…', html`data-act="pop-move" data-session="${sessionOf(w)}" data-id="${i.id}"`, 'link linkbtn') : ''}</div>
    ${where ? html`<div class="mono" style="font-size:12px;color:var(--ter);overflow-wrap:anywhere">${where}</div>` : ''}
    ${c ? ctxBar(c, ` · ${kfmt(c.used)} / ${kfmt(c.window)}`) : ''}
    ${r ? runBlock(w) : ''}
    ${recent.map((s) => html`<div class="step"><span class="dot" style="background:${stepColor(s.status)}"></span>${s.text || s.step}</div>`)}
    ${!recent.length && w.report && !(r && w.state === 'waiting') ? html`<div class="step" style="color:var(--sec)">${w.report}</div>` : ''}
    ${purl ? html`<a class="link" href="${purl}" target="_blank" rel="noopener">Open the full progress page (screenshots, live page, report) →</a>` : ''}</div>`;
}

export function panel(i) {
  const p = projectById(i.project_id);
  const prs = issuePrs(i);
  const openUrl = (i.workspaces.find((w) => safeUrl(w.open_url)) || {}).open_url;
  const active = hubRun(i, ['running', 'queued']);
  const talk = [...i.workspaces].reverse().find(canMessage);
  const manual = i.column_source === 'manual';
  const dispatchWhy = canDispatch() ? '' : NO_DISPATCH;
  return html`<aside class="panel" aria-label="Task details"><div class="k">${typeIcon(i.type)}${i.key || '—'} · ${projectName(p)}<span class="grow"></span><button class="ibtn" data-act="close-panel" title="Close (Esc)" aria-label="Close">✕</button></div>
  <h2>${i.title}</h2>
  <div class="row"><span>State</span><span>${colLabel(i.column)}${i.state_guessed ? ' (inferred)' : ''}${i.archived ? ' · archived' : ''} ${manual ? html`<span class="tag lock">Placed in this column by hand</span> ${wbtn('Back to automatic', html`data-act="col-auto" data-id="${i.id}"`, 'link linkbtn')} ` : ''}${wbtn('Column ▾', html`data-act="pop-column" data-id="${i.id}" aria-haspopup="listbox"`, 'link linkbtn')}</span></div>
  <div class="row"><span>Requirement</span><span>${p ? html`<a class="link" href="#/p/${encodeURIComponent(p.id)}">${projectName(p)}</a>` : 'Unsorted'} ${wbtn('Change', html`data-act="pop-project" data-id="${i.id}" aria-haspopup="listbox"`, 'link linkbtn')}</span></div>
  <div class="row"><span>Repo</span><span>${i.repo || '—'}</span></div>
  ${i.body ? html`<div class="row"><span>Description</span><span style="white-space:pre-wrap">${i.body}</span></div>` : ''}
  ${i.derived_from ? html`<div class="row"><span>Spawned from</span><span>${i.derived_from} (no shared branch / PR / ticket, so it is a task of its own)</span></div>` : ''}
  ${i.collapsed ? html`<div class="row"><span>Folded</span><span>${i.collapsed.count} one-off Codex runs without a branch; the latest ${i.workspaces.length} are listed below</span></div>` : ''}
  <div class="box"><h3>Runs (workspaces)${wbtn('+ Dispatch another', html`data-act="dispatch" data-id="${i.id}"`, 'link linkbtn', dispatchWhy)}</h3>
   ${i.workspaces.length ? i.workspaces.map((w, n) => workspace(w, i, n === 0)) : html`<div class="ws"><div class="h">${avatar('')}<b>Not dispatched yet</b></div></div>`}</div>
  <div class="box"><h3>PR</h3>${prs.length ? prs.map((x) => html`<div class="step"><span class="dot" style="background:${x.state === 'MERGED' ? 'var(--purple)' : ciOf(x).color}"></span><a class="plain" href="${safeUrl(x.url)}" target="_blank" rel="noopener">${prLabel(x)}</a> · ${prStatusText(x)}</div>`) : html`<div class="step" style="color:var(--ter)">No PR yet</div>`}</div>
  <div class="box"><h3>Docs and designs${wbtn('+ Link', html`data-act="doc-new" data-target="issue:${i.id}"`, 'link linkbtn')}</h3>${i.docs.length ? i.docs.map((d) => html`<div class="step"><a class="plain" href="#/d/${encodeURIComponent(d.id)}">${d.title}</a></div>`) : html`<div class="step" style="color:var(--ter)">No docs yet</div>`}</div>
  <div class="btnrow">${openUrl ? html`<a class="btn pri" href="${safeUrl(openUrl)}">Open in Claude</a>` : html`<button class="btn pri" disabled title="This run has no Claude link">Open in Claude</button>`}${wbtn('Message the agent', html`data-act="focus-msg" data-run="${talk ? talk.run.id : ''}"`, 'btn', talk ? '' : 'Only for stopped runs dispatched by Agent Hub')}${wbtn('Stop', html`data-act="stop" data-run="${active ? active.run.id : ''}"`, 'btn', active ? '' : 'No running or queued Agent Hub run')}${i.archived ? wbtn('Unarchive', html`data-act="archive" data-id="${i.id}" data-on="0"`) : wbtn('Archive', html`data-act="archive" data-id="${i.id}" data-on="1"`)}</div>
  <div class="hint" style="margin-top:10px">"Message the agent" works only for runs Agent Hub dispatched; for a Desktop conversation use "Open in Claude".</div></aside>`;
}
