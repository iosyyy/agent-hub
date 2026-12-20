import { html, safeUrl, pct } from '../html.js';
import {
  avatar, typeIcon, colLabel, ciOf, prLabel, prStatusText, stepColor, kfmt, ctxColor, WS_KIND, RUN_STATE, RUN_COLOR, money,
} from '../util.js';
import { state, projectById, projectName, issuePrs, canWrite, canDispatch, RO_TITLE, hubRun, profileByName } from '../store.js';
import { ctxBar } from './card.js';
import { NO_DISPATCH } from './forms.js';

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

const LOG_KIND = { text: '', tool: '工具', result: '结果', error: '错误', system: '系统' };

function runLog(run) {
  const L = state.logs[run.id];
  if (!L) return '';
  if (L.error && !L.log) return html`<div class="runlog"><div class="lg error">${L.error}</div></div>`;
  if (!L.log) return html`<div class="runlog"><div class="lg system">读取中…</div></div>`;
  return html`<div class="runlog" data-scroll="log-${run.id}" data-log="${run.id}" tabindex="0" aria-label="运行记录">${L.log.length ? L.log.map((x) => html`<div class="lg ${LOG_KIND[x.kind] === undefined ? 'text' : x.kind}">${LOG_KIND[x.kind] ? html`<b>${LOG_KIND[x.kind]}</b>` : ''}${x.text}</div>`) : html`<div class="lg system">还没有记录</div>`}${run.state === 'running' || run.state === 'queued' ? html`<div class="lg system">每 3 秒刷新</div>` : ''}</div>`;
}

function runBlock(w) {
  const r = w.run;
  const st = RUN_STATE[r.state] || r.state;
  const budget = Number(r.budget_usd) || 0;
  const v = budget ? (Number(r.cost_usd) || 0) / budget : 0;
  const draftKey = 'msg-' + r.id;
  const open = !!state.logs[r.id];
  return html`
    <div class="ctx">花费<span class="b"><i style="width:${pct(v)}%;background:${ctxColor(v)}"></i></span>${money(r.cost_usd)} / ${budget ? money(budget) : '不限'}</div>
    ${r.state === 'failed' && r.error ? html`<div class="need ci-red">✗ ${r.error}</div>` : ''}
    ${w.state === 'waiting' && w.report ? html`<div class="need">✋ ${w.report.replace(/^需要你[：:]\s*/, '')}</div>` : ''}
    <div><button type="button" class="link linkbtn" data-act="log" data-run="${r.id}" aria-expanded="${open}">${open ? '收起运行记录' : '看运行记录'}</button></div>
    ${open ? runLog(r) : ''}
    ${canMessage(w) ? html`<div class="msg"><textarea data-keep="${draftKey}" data-draft="${draftKey}" aria-label="发消息给 agent" placeholder="接着说……agent 会在同一个 worktree 里继续（${st}）"${canWrite() ? '' : html` disabled title="${RO_TITLE}"`}>${state.drafts[draftKey] || ''}</textarea><div class="btnrow" style="margin-top:6px;justify-content:flex-end">${wbtn('发送', html`data-act="send" data-run="${r.id}"`, 'btn pri')}</div></div>` : ''}`;
}

function workspace(w, i, first) {
  const r = w.run;
  const kind = WS_KIND[w.source] || w.source;
  const where = [r ? r.worktree || w.worktree : w.worktree, r ? r.branch || w.branch : w.branch].filter(Boolean).join(' · ');
  const c = !r && first && i.context && i.context.window ? i.context : null;
  const prog = w.progress;
  const recent = prog && Array.isArray(prog.recent) ? prog.recent.slice(-3) : [];
  const purl = prog ? safeUrl(prog.url) : '';
  const model = w.model || (r && ((profileByName(r.profile) || {}).label || r.model)) || '未知模型';
  const stop = r && (r.state === 'running' || r.state === 'queued');
  const stateTag = r
    ? r.state === 'running'
      ? html`<span class="live"><i></i>在跑</span>`
      : html`<span class="tag" style="color:${RUN_COLOR[r.state] || 'var(--sec)'}">${RUN_STATE[r.state] || r.state}</span>`
    : w.live
      ? html`<span class="live"><i></i>在跑</span>`
      : '';
  return html`<div class="ws" data-ws="${w.id}"><div class="h">${avatar(model)}<b>${model} · ${kind}</b>${stateTag}${!r && i.state_guessed ? html`<span class="tag guess">状态为推断</span>` : ''}<span class="grow"></span>${stop ? wbtn('停止', html`data-act="stop" data-run="${r.id}"`, 'link linkbtn') : ''}${w.native_id ? wbtn('移到…', html`data-act="pop-move" data-session="${sessionOf(w)}" data-id="${i.id}"`, 'link linkbtn') : ''}</div>
    ${where ? html`<div class="mono" style="font-size:12px;color:var(--ter);overflow-wrap:anywhere">${where}</div>` : ''}
    ${c ? ctxBar(c, ` · ${kfmt(c.used)} / ${kfmt(c.window)}`) : ''}
    ${r ? runBlock(w) : ''}
    ${recent.map((s) => html`<div class="step"><span class="dot" style="background:${stepColor(s.status)}"></span>${s.text || s.step}</div>`)}
    ${!recent.length && w.report && !(r && w.state === 'waiting') ? html`<div class="step" style="color:var(--sec)">${w.report}</div>` : ''}
    ${purl ? html`<a class="link" href="${purl}" target="_blank" rel="noopener">打开完整进度页（截图对比、实时页面、报告）→</a>` : ''}</div>`;
}

export function panel(i) {
  const p = projectById(i.project_id);
  const prs = issuePrs(i);
  const openUrl = (i.workspaces.find((w) => safeUrl(w.open_url)) || {}).open_url;
  const active = hubRun(i, ['running', 'queued']);
  const talk = [...i.workspaces].reverse().find(canMessage);
  const manual = i.column_source === 'manual';
  const dispatchWhy = canDispatch() ? '' : NO_DISPATCH;
  return html`<aside class="panel" aria-label="任务详情"><div class="k">${typeIcon(i.type)}${i.key || '—'} · ${projectName(p)}<span class="grow"></span><button class="ibtn" data-act="close-panel" title="关闭 Esc" aria-label="关闭">✕</button></div>
  <h2>${i.title}</h2>
  <div class="row"><span>状态</span><span>${colLabel(i.column)}${i.state_guessed ? '（推断）' : ''}${i.archived ? ' · 已归档' : ''} ${manual ? html`<span class="tag lock">已手动放到此列</span> ${wbtn('恢复自动', html`data-act="col-auto" data-id="${i.id}"`, 'link linkbtn')} ` : ''}${wbtn('列 ▾', html`data-act="pop-column" data-id="${i.id}" aria-haspopup="listbox"`, 'link linkbtn')}</span></div>
  <div class="row"><span>需求</span><span>${p ? html`<a class="link" href="#/p/${encodeURIComponent(p.id)}">${projectName(p)}</a>` : '未归类'} ${wbtn('改', html`data-act="pop-project" data-id="${i.id}" aria-haspopup="listbox"`, 'link linkbtn')}</span></div>
  <div class="row"><span>仓库</span><span>${i.repo || '—'}</span></div>
  ${i.body ? html`<div class="row"><span>说明</span><span style="white-space:pre-wrap">${i.body}</span></div>` : ''}
  ${i.derived_from ? html`<div class="row"><span>派生自</span><span>${i.derived_from}（没有同分支 / PR / 单号，所以单独成任务）</span></div>` : ''}
  ${i.collapsed ? html`<div class="row"><span>折叠</span><span>${i.collapsed.count} 个没有分支的 Codex 一次性运行，下面列最近的 ${i.workspaces.length} 个</span></div>` : ''}
  <div class="box"><h3>执行（Workspace）${wbtn('＋ 再派一个', html`data-act="dispatch" data-id="${i.id}"`, 'link linkbtn', dispatchWhy)}</h3>
   ${i.workspaces.length ? i.workspaces.map((w, n) => workspace(w, i, n === 0)) : html`<div class="ws"><div class="h">${avatar('')}<b>还没派发</b></div></div>`}</div>
  <div class="box"><h3>PR</h3>${prs.length ? prs.map((x) => html`<div class="step"><span class="dot" style="background:${x.state === 'MERGED' ? 'var(--purple)' : ciOf(x).color}"></span><a class="plain" href="${safeUrl(x.url)}" target="_blank" rel="noopener">${prLabel(x)}</a> · ${prStatusText(x)}</div>`) : html`<div class="step" style="color:var(--ter)">还没有 PR</div>`}</div>
  <div class="box"><h3>文档与设计稿${wbtn('＋ 关联', html`data-act="doc-new" data-target="issue:${i.id}"`, 'link linkbtn')}</h3>${i.docs.length ? i.docs.map((d) => html`<div class="step"><a class="plain" href="#/d/${encodeURIComponent(d.id)}">${d.title}</a></div>`) : html`<div class="step" style="color:var(--ter)">还没有文档</div>`}</div>
  <div class="btnrow">${openUrl ? html`<a class="btn pri" href="${safeUrl(openUrl)}">在 Claude 里打开</a>` : html`<button class="btn pri" disabled title="这个执行没有 Claude 链接">在 Claude 里打开</button>`}${wbtn('发消息给 agent', html`data-act="focus-msg" data-run="${talk ? talk.run.id : ''}"`, 'btn', talk ? '' : '只对 Agent Hub 派发、已经停下的执行有效')}${wbtn('停止', html`data-act="stop" data-run="${active ? active.run.id : ''}"`, 'btn', active ? '' : '没有在跑或排队的 Agent Hub 执行')}${i.archived ? wbtn('取消归档', html`data-act="archive" data-id="${i.id}" data-on="0"`) : wbtn('归档', html`data-act="archive" data-id="${i.id}" data-on="1"`)}</div>
  <div class="hint" style="margin-top:10px">"发消息给 agent"只对 Agent Hub 自己派发的执行有效；Desktop 对话请点"在 Claude 里打开"。</div></aside>`;
}
