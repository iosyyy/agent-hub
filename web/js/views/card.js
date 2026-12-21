import { html, cssColor, pct } from '../html.js';
import { avatar, typeIcon, ctxColor, ciOf, prLabel, SOURCE_LABEL } from '../util.js';
import { projectById, projectName, issuePrs, isAutoMember, isLive, canWrite } from '../store.js';

export function ctxBar(c, suffix = '') {
  if (!c || !c.window) return '';
  const v = (c.used || 0) / c.window;
  return html`<div class="ctx">Context<span class="b"><i style="width:${pct(v)}%;background:${ctxColor(v)}"></i></span>${pct(v)}%${suffix}</div>`;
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
    auto && html`<span class="tag">Filed automatically · ${i.membership.evidence || 'rule'}</span>`,
    locked && html`<span class="tag lock">Pinned by hand</span>`,
    i.column_source === 'manual' && html`<span class="tag lock">Placed in this column by hand${canWrite() ? html` · <button type="button" class="tagbtn" data-act="col-auto" data-id="${i.id}">Back to automatic</button>` : ''}</span>`,
    i.state_guessed && html`<span class="tag guess">${src || 'Source'} · state inferred</span>`,
  ].filter(Boolean);
  return html`<div class="${cls}" data-issue="${i.id}" tabindex="0" role="button" aria-label="${i.title}"${canWrite() ? html` draggable="true" aria-keyshortcuts="Shift+ArrowLeft Shift+ArrowRight"` : ''}><div class="t">${i.title}</div>
  ${i.needs ? html`<div class="need">✋ ${i.needs}</div>` : ''}${i.ci_red ? html`<div class="need ci-red">✗ CI failed${fail ? ` (${fail})` : ''}</div>` : ''}
  ${i.column === 'running' && i.last_step ? html`<div class="last">${i.last_step}</div>` : ''}
  ${i.collapsed ? html`<div class="fold">Latest: ${i.last_step}. Open it to see them all (up to 30).</div>` : ''}
  ${showCtx ? ctxBar(i.context) : ''}
  <div class="proj${auto ? ' auto' : ''}"><i style="background:${cssColor(p ? p.color : '#738496')}"></i><span>${projectName(p)}</span></div>
  ${tags.length ? html`<div class="tags">${tags}</div>` : ''}
  <div class="meta">${typeIcon(i.type)}<span class="k">${i.key || '—'}</span><span class="tag">${i.repo || '—'}</span>
   <span class="r">${isLive(i) ? html`<span class="live"><i></i>running</span>` : ''}${pr ? html`<span class="pr"><span class="dot" style="background:${ciOf(pr).color}"></span>${prLabel(pr)}</span>` : ''}
   ${avatar(ws && ws.model)}</span></div></div>`;
}
