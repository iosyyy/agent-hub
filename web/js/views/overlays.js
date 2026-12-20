import { html, safeUrl } from '../html.js';
import { typeIcon, colLabel, prLabel, ago, DOC_KIND } from '../util.js';
import { state, issues, projects, projectById, projectName, allDocs, now, issueById } from '../store.js';

// ---- ⌘K palette --------------------------------------------------------------------------------
export const pal = { q: '', sel: 0, remote: [], items: [] };

function hl(text, q) {
  const t = String(text || '');
  if (!q) return t;
  const i = t.toLowerCase().indexOf(q.toLowerCase());
  if (i < 0) return t;
  return html`${t.slice(0, i)}<mark>${t.slice(i, i + q.length)}</mark>${t.slice(i + q.length)}`;
}

function localResults(q) {
  const ql = q.trim().toLowerCase();
  const has = (...xs) => !ql || xs.filter(Boolean).join(' ').toLowerCase().includes(ql);
  const out = [];
  for (const i of issues()) {
    const p = projectById(i.project_id);
    const branches = i.workspaces.map((w) => w.branch).join(' ');
    if (has(i.title, i.key, branches, i.needs)) {
      out.push({ kind: 'issue', id: i.id, title: i.title, sub: `${p ? p.key || p.title : '未归类'} · ${colLabel(i.column)}`, type: i.type, href: `#/i/${encodeURIComponent(i.id)}` });
    }
  }
  for (const p of projects()) {
    if (has(p.key, p.title)) out.push({ kind: 'project', id: p.id, title: projectName(p), sub: `${p.issue_count ?? 0} 个任务`, href: `#/p/${encodeURIComponent(p.id)}` });
  }
  for (const pr of state.board ? state.board.prs : []) {
    if (has(pr.title, prLabel(pr), pr.branch)) out.push({ kind: 'pr', id: pr.url, title: `${prLabel(pr)} ${pr.title}`, sub: pr.branch || '', href: pr.url, ext: true });
  }
  for (const d of allDocs()) {
    if (has(d.title, d.kind)) out.push({ kind: 'doc', id: d.id, title: d.title, sub: DOC_KIND[d.kind] || d.kind || '文档', href: `#/d/${encodeURIComponent(d.id)}` });
  }
  return out;
}

function mergeRemote(local) {
  const seen = new Set(local.map((x) => x.kind + ':' + x.id));
  const extra = [];
  for (const r of pal.remote) {
    if (!r || !r.kind || r.kind === 'action' || seen.has(r.kind + ':' + r.id)) continue;
    seen.add(r.kind + ':' + r.id);
    let href = '';
    if (r.href && safeUrl(r.href)) href = safeUrl(r.href);
    else if (r.kind === 'issue') href = `#/i/${encodeURIComponent(r.id)}`;
    else if (r.kind === 'project') href = `#/p/${encodeURIComponent(r.id)}`;
    else if (r.kind === 'doc') href = `#/d/${encodeURIComponent(r.id)}`;
    else if (r.kind === 'pr') href = safeUrl(r.id);
    const i = r.kind === 'issue' ? issueById(r.id) : null;
    extra.push({ kind: r.kind, id: r.id, title: r.title, sub: r.sub || r.hit || '', type: i && i.type, href, ext: /^https?:/.test(href) && !href.startsWith(location.origin) });
  }
  return local.concat(extra);
}

const GROUPS = [
  ['issue', '任务'],
  ['project', '需求'],
  ['pr', 'PR'],
  ['doc', '文档'],
];

export function paletteItems() {
  const q = pal.q.trim();
  let res = mergeRemote(localResults(q));
  const cap = q ? 8 : 5;
  const groups = GROUPS.map(([k, l]) => [l, res.filter((r) => r.kind === k).slice(0, cap)]).filter(([, xs]) => xs.length);
  const actions = [
    { kind: 'action', id: 'new', title: q ? `＋ 新建任务：“${q.length > 24 ? q.slice(0, 24) + ' …' : q + ' …'}”` : '＋ 新建任务', sub: 'C' },
    { kind: 'action', id: 'new-project', title: q ? `＋ 新建需求：“${q.length > 24 ? q.slice(0, 24) + ' …' : q + ' …'}”` : '＋ 新建需求', sub: '' },
    { kind: 'action', id: 'prs', title: '打开 PR 与 CI 视图', sub: 'G P', href: '#/prs' },
  ];
  groups.push(['动作', actions]);
  pal.items = groups.flatMap(([, xs]) => xs);
  if (pal.sel >= pal.items.length) pal.sel = Math.max(0, pal.items.length - 1);
  return groups;
}

export function paletteList() {
  const q = pal.q.trim();
  let n = -1;
  const groups = paletteItems();
  return html`${groups.map(([label, xs]) => html`<div class="g"><div class="gh">${label}</div>${xs.map((x) => {
    n += 1;
    return html`<div class="it${n === pal.sel ? ' on' : ''}" data-pal="${n}" role="option" aria-selected="${n === pal.sel}">${x.kind === 'issue' ? typeIcon(x.type) : ''}<span class="itt">${x.kind === 'action' ? x.title : hl(x.title, q)}</span><span class="s">${x.sub}</span></div>`;
  })}</div>`)}`;
}

export function paletteView() {
  return html`<div class="pal" role="dialog" aria-modal="true" aria-label="命令面板">
  <input data-keep="pal" value="${pal.q}" placeholder="搜索需求、任务、PR、分支" aria-label="搜索" autocomplete="off">
  <div class="pal-list" role="listbox">${paletteList()}</div>
  <div class="foot"><span><kbd>↑↓</kbd> 选择</span><span><kbd>↵</kbd> 打开</span><span><kbd>Esc</kbd> 关闭</span><span style="margin-left:auto">搜标题、单号、分支、PR、文档正文；对话原话暂不索引</span></div></div>`;
}

// ---- bell ---------------------------------------------------------------------------------------
export function readSet(prefRead) {
  return new Set(prefRead || []);
}

export function eventMeta(e) {
  const m = /^issue:(.+)$/.exec(e.ref || '');
  const i = m ? issueById(m[1]) : null;
  const p = i ? projectById(i.project_id) : null;
  let lead = '';
  if (e.kind === 'attention' && i && i.needs) lead = i.needs;
  else if (e.major && e.kind === 'major') lead = '进度页 major 步骤';
  else lead = p ? p.key || p.title : i ? '未归类' : '';
  return [lead, ago(e.ts, now())].filter(Boolean).join(' · ');
}

export const EV_COLOR = { attention: 'var(--yellow)', ci_red: 'var(--red)', fail: 'var(--red)', major: 'var(--green)', merged: 'var(--green)', review: 'var(--blue)' };

export function bellView(events, isUnread, tools = { theme: '', danmaku: true }) {
  return html`<div class="h">通知 <button class="link linkbtn" data-act="read-all">全部标为已读</button></div>
  <div class="bell-list">${events.length ? events.map((e) => html`<button class="ev${isUnread(e) ? ' unread' : ''}" data-ev="${e.id}"><span class="dot" style="background:${EV_COLOR[e.kind] || 'var(--blue)'};margin-top:6px"></span><div>${e.text}<div class="m">${eventMeta(e)}</div></div></button>`) : html`<div class="ev"><div class="m">还没有通知</div></div>`}</div>
  <div class="hint" style="margin:10px 14px">浏览器通知和提示音：<b>还没开</b>（要你点头后才加这个开关）。</div>
  <div class="bell-tools"><button class="btn" data-act="theme">明暗：${tools.theme}</button><button class="btn" data-act="danmaku">弹幕：${tools.danmaku ? '开' : '关'}</button></div>`;
}
