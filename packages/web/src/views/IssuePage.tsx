'use client';

import '@/features/workspace-tabs/styles';
import './issue-page.css';

import type { Board, Issue, Workspace } from '@shared/types';
import Link from 'next/link';
import { type MouseEvent, useState } from 'react';

import { AgentLogo, hasAgentLogo } from '@/components/AgentLogo';
import { useShell } from '@/components/shell-context';
import { ApprovalBox, RunRequestBox } from '@/features/approvals/Approvals';
import { ActivityList } from '@/features/hierarchy/Activity';
import { CategoryChip, StatusChip } from '@/features/hierarchy/bits';
import { EstimateEdit } from '@/features/hierarchy/EstimateEdit';
import { useIssuePickers } from '@/features/issues/pickers';
import { type WorkspaceTab, workspaceTabs } from '@/features/workspace-tabs/registry';
import { WorkspaceTabBody } from '@/features/workspace-tabs/WorkspaceTabsHost';
import { patchIssue, stopRun } from '@/lib/api';
import {
  agentMark,
  agentProgress,
  ago,
  handlingWorkspace,
  issueById,
  issueByRef,
  issuePrs,
  issueTags,
  projectById,
  projectName,
  prStatusText,
  STATE_SOURCE_LABEL,
  taskId,
  withIssue,
  WS_KIND,
} from '@/lib/board';
import { CAT_SOURCE_LABEL, categoryOf } from '@/lib/hierarchy';
import { useAction } from '@/lib/mutations';
import { useBoard } from '@/lib/queries';
import { issuePageHref, issuePanelHref, useUrlState } from '@/lib/url-state';
import { safeUrl } from '@/lib/urls';

import { AgentAvatar, IssueTitle, PrioChip, TagChip, titleText, TypeIcon } from './bits';

const el = (e: MouseEvent<HTMLElement>) => e.currentTarget as HTMLElement;
const isLiveRun = (w: Workspace) => !!w.run && (w.run.state === 'running' || w.run.state === 'queued');

/** The tabs under the sub-tasks (design: 活动 / 对话 / 改动 / Git / 进程); all but 活动 belong to one workspace. */
const TABS: { id: string; label: string; ws?: string }[] = [
  { id: 'activity', label: '活动' },
  { id: 'chat', label: '对话', ws: 'chat' },
  { id: 'changes', label: '改动', ws: 'changes' },
  { id: 'git', label: 'Git', ws: 'git' },
  { id: 'processes', label: '进程', ws: 'processes' },
];
const NO_TAB: Record<string, string> = {
  chat: '这个 agent 没有能接着聊的对话',
  changes: '这个 agent 没有工作目录，看不了改动',
  git: '这个 agent 没有工作目录',
  processes: '只有 Agent Hub 派发的执行有进程',
};

function tabsOf(w: Workspace | undefined): WorkspaceTab[] {
  if (!w) return [];
  return workspaceTabs.filter((t) => {
    try {
      return t.when(w as unknown as Record<string, unknown>);
    } catch {
      return false;
    }
  });
}

/** "12-18" in the viewer's time zone. */
function mmdd(ts: number): string {
  const d = new Date(ts * 1000);
  return `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** /issue?id=<issue id or task ID> — the task on a page of its own (design/issue-page.html, after Jira's issue view). */
export function IssuePageView() {
  const { data, isPending } = useBoard();
  const id = useUrlState((s) => s.id);
  const board = data?.board;
  const i = issueByRef(board, id);
  if (isPending || !board)
    return (
      <div className="ipage" data-testid="issuepage">
        <div className="ipmain">
          <div className="iptitle">
            <h1>加载中…</h1>
          </div>
        </div>
      </div>
    );
  if (!i)
    return (
      <div className="ipage" data-testid="issuepage">
        <div className="ipmain">
          <div className="iptitle">
            <h1>找不到这个任务</h1>
          </div>
          <p className="ipdesc ipnone">
            {id ? `「${id}」可能已经被合并、归档或改了编号。` : '没有指定任务。'}{' '}
            <Link className="iplink" href="/">
              回到看板
            </Link>
          </p>
        </div>
      </div>
    );
  return <IssuePage key={i.id} board={board} issue={i} />;
}

function IssuePage({ board, issue: i }: { board: Board; issue: Issue }) {
  // The workspace the tabs follow: the one handling the task, until 负责 agent picks another.
  const [wid, setWid] = useState<string | null>(null);
  const ws = i.workspaces.find((w) => w.id === wid) ?? handlingWorkspace(i);
  const avail = tabsOf(ws);
  const [tab, setTab] = useState<string>(() => (avail.some((t) => t.id === 'chat') ? 'chat' : 'activity'));
  const cur = TABS.find((t) => t.id === tab) ?? TABS[0]!;
  const wsTab = cur.ws ? avail.find((t) => t.id === cur.ws) : undefined;
  return (
    <div className="ipage" data-testid="issuepage">
      <div className="ipmain">
        <Crumb board={board} issue={i} />
        <div className="iptitle">
          <span className="ipty">
            <TypeIcon type={i.type} />
          </span>
          <h1>
            <IssueTitle title={i.title} />
          </h1>
        </div>
        <Actions board={board} issue={i} />
        <ApprovalBox board={board} issue={i} />
        <RunRequestBox board={board} issue={i} />
        <section className="ipsec" aria-label="描述">
          <div className="iph">描述</div>
          {i.body ? <div className="ipdesc">{i.body}</div> : <div className="ipdesc ipnone">还没有描述</div>}
        </section>
        <SubTasks board={board} issue={i} />
        <Relations board={board} issue={i} />
        <div className="iptabs" role="tablist" aria-label="任务">
          {TABS.map((t) => {
            const off = !!t.ws && !avail.some((a) => a.id === t.ws);
            return (
              <button
                key={t.id}
                type="button"
                role="tab"
                aria-selected={t.id === cur.id}
                disabled={off}
                title={off ? (ws ? NO_TAB[t.id] : '还没派发，没有 agent') : undefined}
                onClick={() => setTab(t.id)}
              >
                {t.label}
              </button>
            );
          })}
        </div>
        <div className={cur.id === 'activity' ? 'ipbody ipact' : 'ipbody'} role="tabpanel" aria-label={cur.label}>
          {cur.id === 'activity' ? (
            <div className="rlist">
              <ActivityList board={board} list={[i]} limit={30} />
            </div>
          ) : ws && wsTab ? (
            <WorkspaceTabBody key={`${ws.id}-${wsTab.id}`} tab={wsTab} issueId={i.id} workspaceId={ws.id} />
          ) : (
            <div className="ipempty">{ws ? NO_TAB[cur.id] : '还没派发，没有 agent'}</div>
          )}
        </div>
      </div>
      <Side board={board} issue={i} ws={ws} onPickWs={setWid} />
    </div>
  );
}

/** 项目 / 需求 / 编号, each a link; on the right 回到看板面板 (the board with this task's panel) and ⋯. */
function Crumb({ board, issue: i }: { board: Board; issue: Issue }) {
  const s = useUrlState();
  const p = projectById(board, i.project_id);
  const space = (board.spaces ?? []).find((x) => x.key === i.space);
  const id = taskId(i) || i.key || '';
  return (
    <div className="ipcrumb">
      <nav aria-label="位置">
        {space ? (
          <>
            <Link href={`/?space=${encodeURIComponent(space.key)}`} title={`项目 ${space.name}`}>
              {space.name}
            </Link>
            {' / '}
          </>
        ) : null}
        {p ? (
          <Link href={`/project?id=${encodeURIComponent(p.id)}`} title="需求">
            {projectName(p)}
          </Link>
        ) : (
          <Link href="/inbox" title="还没挂到需求">
            未归类
          </Link>
        )}
        {id ? (
          <>
            {' / '}
            <Link className="ipcur" href={issuePageHref(i.id, s)} title={`${id}（可复制链接）`}>
              {id}
            </Link>
          </>
        ) : null}
      </nav>
      <span className="ipnav">
        <Link href={issuePanelHref(i.id, s)} title="回到看板，打开这个任务的侧栏">
          ⤡ 回到看板面板
        </Link>
        {' · '}
        <More issue={i} />
      </span>
    </div>
  );
}

/** ⋯: the panel's other actions (在 Claude 里打开, 停止, 关联文档, 归档). */
function More({ issue: i }: { issue: Issue }) {
  const { pick, openDoc, fixture } = useShell();
  const act = useAction(fixture);
  const openUrl = safeUrl(i.workspaces.find((w) => safeUrl(w.open_url))?.open_url);
  const live = i.workspaces.filter(isLiveRun);
  const run = (v: string) => {
    if (v === 'claude' && openUrl) window.location.href = openUrl;
    if (v === 'stop') void act(() => Promise.all(live.map((w) => stopRun(w.run!.id))), { ok: live.length > 1 ? `已停止 ${live.length} 个执行` : '已停止' });
    if (v === 'doc') openDoc({ issue_id: i.id });
    if (v === 'archive')
      void act(() => patchIssue(i.id, { archived: !i.archived }), {
        ok: i.archived ? '已取消归档' : '已归档',
        optimistic: (b) => withIssue(b, i.id, { archived: !i.archived }),
      });
  };
  return (
    <button
      type="button"
      className="ipmore"
      aria-label="更多操作"
      title="更多操作"
      aria-haspopup="dialog"
      onClick={(e) =>
        pick({
          anchor: el(e),
          title: '更多操作',
          search: false,
          groups: [
            {
              items: [
                ...(openUrl ? [{ value: 'claude', label: '在 Claude 里打开' }] : []),
                ...(live.length ? [{ value: 'stop', label: live.length > 1 ? `停止 ${live.length} 个执行` : '停止执行' }] : []),
                { value: 'doc', label: '关联文档或设计稿…' },
                { value: 'archive', label: i.archived ? '取消归档' : '归档' },
              ],
            },
          ],
          onPick: run,
        })
      }
    >
      ⋯
    </button>
  );
}

/** ＋ 子任务 / 🔗 关联任务 / ▶ 派一个 agent. */
function Actions({ board, issue: i }: { board: Board; issue: Issue }) {
  const { openNew, openDispatch } = useShell();
  const pk = useIssuePickers(board);
  const can = !!board.capabilities?.dispatch;
  return (
    <div className="ipacts">
      <button type="button" className="ipbtn" onClick={() => openNew({ parent_id: i.id, project_id: i.project_id ?? undefined })}>
        ＋ 子任务
      </button>
      <button type="button" className="ipbtn" onClick={(e) => pk.relation(el(e), i)} aria-haspopup="dialog">
        🔗 关联任务
      </button>
      <button type="button" className="ipbtn" onClick={() => openDispatch(i.id)} disabled={!can} title={can ? undefined : '本机找不到仓库或运行程序，暂时不能派发'}>
        ▶ 派一个 agent
      </button>
    </div>
  );
}

/** 子任务: done count, the bar, one row per child (type, ID, title, status, agent) like the requirement page. */
function SubTasks({ board, issue: i }: { board: Board; issue: Issue }) {
  const s = useUrlState();
  const pk = useIssuePickers(board);
  const ids = new Set(i.children ?? []);
  for (const x of board.issues) if (x.parent_id === i.id) ids.add(x.id);
  const kids = [...ids].map((id) => issueById(board, id)).filter((x): x is Issue => !!x);
  const done = kids.filter((k) => k.column === 'done').length;
  const todo = kids.filter((k) => k.column === 'todo').length;
  const doing = kids.length - done - todo;
  return (
    <section className="ipsec" aria-label="子任务">
      <div className="iph iphr">
        <span>子任务</span>
        <span className="ipcount">{kids.length ? `${done}/${kids.length} 完成` : '没有子任务'}</span>
      </div>
      <div className="rbar ipbar" role="img" aria-label={`完成 ${done} · 进行中 ${doing} · 待办 ${todo}`}>
        {done ? <span className="h1d" style={{ flex: done }} /> : null}
        {doing ? <span className="h1p" style={{ flex: doing }} /> : null}
        {todo || !kids.length ? <span className="h1t" style={{ flex: todo || 1 }} /> : null}
      </div>
      {kids.length ? (
        <div className="ipsub">
          {kids.map((k) => {
            const kid = taskId(k);
            const w = handlingWorkspace(k);
            return (
              <div className="iprow" key={k.id} data-issue-row={k.id}>
                <span>
                  <CategoryChip cat={categoryOf(k).cat} onClick={(e) => pk.category(el(e), k)} />
                </span>
                <Link className="ipkey" href={issuePageHref(k.id, s)} title={`打开 ${kid || titleText(k.title)}`}>
                  {kid || '—'}
                </Link>
                <span className="ipst-t">
                  <IssueTitle title={k.title} />
                </span>
                <span>
                  <StatusChip col={k.column} onClick={(e) => pk.column(el(e), k)} />
                </span>
                <span className="ipag">{w ? <AgentAvatar ws={w} /> : <span className="h1noag" title="还没有 agent" aria-label="还没有 agent" />}</span>
              </div>
            );
          })}
        </div>
      ) : null}
    </section>
  );
}

/** 关联任务, only when the task has links (the 🔗 button adds them). */
function Relations({ board, issue: i }: { board: Board; issue: Issue }) {
  const s = useUrlState();
  const rels = (i.relations ?? []).map((r) => ({ r, x: issueById(board, r.issue_id) }));
  if (!rels.length) return null;
  const LABEL: Record<string, string> = { blocks: '阻塞', blocked_by: '被阻塞', related: '相关', duplicate: '重复' };
  return (
    <section className="ipsec" aria-label="关联任务">
      <div className="iph iphr">
        <span>关联任务</span>
        <span className="ipcount">{rels.length} 条</span>
      </div>
      <div className="rlist">
        {rels.map(({ r, x }) => (
          <div className="h1it" key={r.id}>
            <span className="h1rel">{LABEL[r.type] ?? r.type}</span>
            {x ? (
              <Link href={issuePageHref(x.id, s)}>
                {taskId(x)} <IssueTitle title={x.title} />
              </Link>
            ) : (
              <span>{r.issue_id}</span>
            )}
            {x ? <StatusChip col={x.column} /> : null}
          </div>
        ))}
      </div>
    </section>
  );
}

const ST_TEXT: Record<string, string> = { todo: '待办', attention: '等你处理', running: '进行中', review: '待 review', done: '完成' };

/** Right 340 px: the status dropdown and where the state came from, the 详情 box, created / updated / by. */
function Side({ board, issue: i, ws, onPickWs }: { board: Board; issue: Issue; ws: Workspace | undefined; onPickWs: (id: string) => void }) {
  const s = useUrlState();
  const pk = useIssuePickers(board);
  const { pick } = useShell();
  const p = projectById(board, i.project_id);
  const parent = issueById(board, i.parent_id);
  const tags = issueTags(board, i);
  const cat = categoryOf(i);
  const prog = agentProgress(i);
  const prs = issuePrs(i);
  const src = i.state_source === 'hook' || i.state_source === 'agent' ? STATE_SOURCE_LABEL[i.state_source] : i.state_guessed ? STATE_SOURCE_LABEL.inferred : '';
  const by = (x: string | null | undefined) => (x && x !== 'user' && x !== 'default' ? (CAT_SOURCE_LABEL[x as keyof typeof CAT_SOURCE_LABEL] ?? x) : '');
  const model = ws ? ws.model || ws.run?.model || '' : '';
  const mark = agentMark(model);
  const who = i.created_by === 'user' ? '由你建' : i.state_source === 'hook' ? '由 hook 自动建' : i.state_source === 'agent' ? '由 agent 自动建' : '由 Agent Hub 自动建';
  const pickWs = (anchor: HTMLElement) =>
    pick({
      anchor,
      title: '看哪个 agent 的对话和改动',
      search: false,
      groups: [{ items: i.workspaces.map((w) => ({ value: w.id, label: `${w.model || w.run?.model || '未知模型'} · ${WS_KIND[w.source] ?? w.source}`, sub: w.id === ws?.id ? '当前' : w.live ? '在跑' : '' })) }],
      onPick: onPickWs,
    });
  const agent = ws ? (
    <>
      {mark && hasAgentLogo(mark.vendor) ? <AgentLogo vendor={mark.vendor} size={22} /> : <AgentAvatar ws={ws} />}
      <span className="ipagname">
        {model || '未知模型'} · {WS_KIND[ws.source] ?? ws.source}
      </span>
    </>
  ) : (
    <>
      <span className="h1noag" />
      <span className="ipagname ipnone">还没派发</span>
    </>
  );
  return (
    <aside className="ipside" aria-label="任务详情">
      <div className="ipchips">
        <button type="button" className="ipstat" data-col={i.column} onClick={(e) => pk.column(el(e), i)} aria-haspopup="dialog" title={i.column_source === 'manual' ? '你手动放的列（点一下修改）' : '跟随自动（点一下修改）'}>
          {ST_TEXT[i.column] ?? i.column}
          {i.archived ? ' · 已归档' : ''} ▾
        </button>
        {src ? <span className="ipsrc" title={i.state_guessed ? '没有上报，状态是从记录推断的' : '状态来自对话自己上报，不是从记录推断'}>{src}</span> : null}
      </div>
      <div className="ipbox">
        <div className="ipboxh">详情</div>
        <div className="ipf">
          <span>负责 agent</span>
          {i.workspaces.length > 1 ? (
            <button type="button" className="ipv ipagent ipclick" onClick={(e) => pickWs(el(e))} aria-haspopup="dialog" title={`这个任务有 ${i.workspaces.length} 个 agent，点一下换一个看`}>
              {agent}
            </button>
          ) : (
            <span className="ipv ipagent">{agent}</span>
          )}
        </div>
        <div className="ipf">
          <span>类型</span>
          <span className="ipv">
            <CategoryChip cat={cat.cat} onClick={(e) => pk.category(el(e), i)} />
            {by(cat.src) ? <span className="ipby">{cat.src === 'agent' ? '由 agent 选' : by(cat.src)}</span> : null}
          </span>
        </div>
        <div className="ipf">
          <span>优先级</span>
          <span className="ipv">
            <PrioChip p={i.priority} onClick={(e) => pk.priority(el(e), i)} />
            {i.priority_source === 'agent' ? <span className="ipby">由 agent 选</span> : null}
          </span>
        </div>
        <div className="ipf">
          <span>进度</span>
          <span className="ipv" title={prog?.title}>
            {prog ? (
              <>
                <span className="ipprog" role="progressbar" aria-valuenow={prog.pct} aria-valuemin={0} aria-valuemax={100} aria-label="agent 报的进度">
                  <span style={{ width: `${prog.pct}%` }} />
                </span>{' '}
                {prog.label}
              </>
            ) : (
              <span className="ipnone">agent 还没报进度</span>
            )}
          </span>
        </div>
        <div className="ipf">
          <span>标签</span>
          <span className="ipv ipvals">
            {tags.map((t) => (
              <TagChip key={t.id} name={t.name} color={t.color} />
            ))}
            <button type="button" className={tags.length ? 'ipedit' : 'ipedit ipshow'} onClick={(e) => pk.tags(el(e), i)} aria-haspopup="dialog">
              ＋ 标签
            </button>
            {i.tags_source === 'agent' ? <span className="ipby">由 agent 选</span> : null}
          </span>
        </div>
        <div className="ipf">
          <span>估算</span>
          <span className="ipv">
            <EstimateEdit issue={i} />
          </span>
        </div>
        <div className="ipf">
          <span>需求</span>
          <span className="ipv">
            {p ? (
              <Link className="ipplain" href={`/project?id=${encodeURIComponent(p.id)}`} title="打开需求页">
                {projectName(p)}
              </Link>
            ) : (
              '未归类'
            )}
            <button type="button" className="ipedit" onClick={(e) => pk.project(el(e), i)} aria-haspopup="dialog" title="改需求">
              改
            </button>
          </span>
        </div>
        <div className="ipf">
          <span>父任务</span>
          <span className="ipv">
            {parent ? (
              <Link className="ipplain" href={issuePageHref(parent.id, s)}>
                {taskId(parent) ? `${taskId(parent)} ` : ''}
                <IssueTitle title={parent.title} />
              </Link>
            ) : (
              '无'
            )}
            <button type="button" className="ipedit" onClick={(e) => pk.parent(el(e), i)} aria-haspopup="dialog">
              {parent ? '改' : '设置'}
            </button>
          </span>
        </div>
        <div className="ipf">
          <span>PR</span>
          <span className="ipv ipprs">
            {prs.length
              ? prs.map((x) => (
                  <span key={x.url}>
                    <a className="ippr" href={safeUrl(x.url)} target="_blank" rel="noopener noreferrer">
                      #{x.number}
                    </a>{' '}
                    {x.state === 'MERGED' ? '已合并' : x.state === 'CLOSED' ? '已关闭' : prStatusText(x)}
                  </span>
                ))
              : '还没有 PR'}
          </span>
        </div>
      </div>
      <div className="ipfoot">
        {[i.created_at ? `创建于 ${mmdd(i.created_at)}` : '', i.last_at ? `更新于 ${ago(i.last_at, board.now)}` : '', who].filter(Boolean).join(' · ')}
      </div>
    </aside>
  );
}
