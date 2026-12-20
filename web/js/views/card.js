import { html, cssColor, pct } from '../html.js';
import { avatar, typeIcon, ctxColor, ciOf, prLabel, SOURCE_LABEL } from '../util.js';
import { projectById, projectName, issuePrs, isAutoMember, isLive, canWrite } from '../store.js';

export function ctxBar(c, suffix = '') {
  if (!c || !c.window) return '';
  const v = (c.used || 0) / c.window;
  return html`<div class="ctx">上下文<span class="b"><i style="width:${pct(v)}%;background:${ctxColor(v)}"></i></span>${pct(v)}%${suffix}</div>`;
}

export function card(i, { sel = false, focus = false, extraClass = '' } = {}) {
  const p = projectById(i.project_id);
  const auto = isAutoMember(i);
  const locked = !!(i.membership && i.membership.locked);
  const ws = i.workspaces[0];
  const src = ws ? SOURCE_LABEL[ws.source] || ws.source : '';
  const prs = issuePrs(i).filter((x) => x.state === 'OPEN');
  const pr = prs[0];
  const fail = prs.reduce((n, x) => n + (ciOf(x).fail || 0), 0);
  const showCtx = i.column === 'attention' || i.column === 'running';
  const cls = ['card', sel && 'sel', focus && 'focus', i.archived && 'arch', extraClass].filter(Boolean).join(' ');
  const tags = [
    auto && html`<span class="tag">自动归入 · ${i.membership.evidence || '规则'}</span>`,
    locked && html`<span class="tag lock">已手动固定</span>`,
    i.column_source === 'manual' && html`<span class="tag lock">已手动放到此列${canWrite() ? html` · <button type="button" class="tagbtn" data-act="col-auto" data-id="${i.id}">恢复自动</button>` : ''}</span>`,
    i.state_guessed && html`<span class="tag guess">${src || '来源'} · 状态为推断</span>`,
  ].filter(Boolean);
  return html`<div class="${cls}" data-issue="${i.id}" tabindex="0" role="button" aria-label="${i.title}"${canWrite() ? html` draggable="true" aria-keyshortcuts="Shift+ArrowLeft Shift+ArrowRight"` : ''}><div class="t">${i.title}</div>
  ${i.needs ? html`<div class="need">✋ ${i.needs}</div>` : ''}${i.ci_red ? html`<div class="need ci-red">✗ CI 失败${fail ? ` ${fail} 项` : ''}</div>` : ''}
  ${i.column === 'running' && i.last_step ? html`<div class="last">${i.last_step}</div>` : ''}
  ${i.collapsed ? html`<div class="fold">最近一个：${i.last_step}。点开看全部（最多列 30 个）。</div>` : ''}
  ${showCtx ? ctxBar(i.context) : ''}
  <div class="proj${auto ? ' auto' : ''}"><i style="background:${cssColor(p ? p.color : '#738496')}"></i><span>${projectName(p)}</span></div>
  ${tags.length ? html`<div class="tags">${tags}</div>` : ''}
  <div class="meta">${typeIcon(i.type)}<span class="k">${i.key || '—'}</span><span class="tag">${i.repo || '—'}</span>
   <span class="r">${isLive(i) ? html`<span class="live"><i></i>在跑</span>` : ''}${pr ? html`<span class="pr"><span class="dot" style="background:${ciOf(pr).color}"></span>${prLabel(pr)}</span>` : ''}
   ${avatar(ws && ws.model)}</span></div></div>`;
}
