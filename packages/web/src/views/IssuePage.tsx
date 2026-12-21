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
import { t } from '@/i18n';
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
const isLiveRun = (w: Workspace) =>
  !!w.run && (w.run.state === 'running' || w.run.state === 'queued');

/** The tabs under the sub-tasks (design: Activity / Conversation / Changes / Git / Processes); all but Activity belong to one workspace. */
const TABS: { id: string; label: string; ws?: string }[] = [
  {
    id: 'activity',
    get label() {
      return t('Activity');
    },
  },
  {
    id: 'chat',
    get label() {
      return t('Conversation');
    },
    ws: 'chat',
  },
  {
    id: 'changes',
    get label() {
      return t('Changes');
    },
    ws: 'changes',
  },
  { id: 'git', label: 'Git', ws: 'git' },
  {
    id: 'processes',
    get label() {
      return t('Processes');
    },
    ws: 'processes',
  },
];
const NO_TAB: Record<string, string> = {
  get chat() {
    return t('This agent has no conversation to continue');
  },
  get changes() {
    return t('This agent has no working directory, so changes cannot be shown');
  },
  get git() {
    return t('This agent has no working directory');
  },
  get processes() {
    return t('Only runs dispatched by Agent Hub have processes');
  },
};

function tabsOf(w: Workspace | undefined): WorkspaceTab[] {
  if (!w) return [];
  return workspaceTabs.filter((tv) => {
    try {
      return tv.when(w as unknown as Record<string, unknown>);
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
      <div className="ipage">
        <div className="ipmain">
          <div className="iptitle">
            <h1>{t('Loading…')}</h1>
          </div>
        </div>
      </div>
    );
  if (!i)
    return (
      <div className="ipage">
        <div className="ipmain">
          <div className="iptitle">
            <h1>{t('Task not found')}</h1>
          </div>
          <p className="ipdesc ipnone">
            {id
              ? t('"{id}" may have been merged, archived or renumbered.', { id })
              : t('No task given.')}{' '}
            <Link className="iplink" href="/">
              {t('Back to the board')}
            </Link>
          </p>
        </div>
      </div>
    );
  return <IssuePage key={i.id} board={board} issue={i} />;
}

function IssuePage({ board, issue: i }: { board: Board; issue: Issue }) {
  // The workspace the tabs follow: the one handling the task, until Assigned agent picks another.
  const [wid, setWid] = useState<string | null>(null);
  const ws = i.workspaces.find((w) => w.id === wid) ?? handlingWorkspace(i);
  const avail = tabsOf(ws);
  const [tab, setTab] = useState<string>(() =>
    avail.some((tv) => tv.id === 'chat') ? 'chat' : 'activity',
  );
  const cur = TABS.find((tv) => tv.id === tab) ?? TABS[0]!;
  const wsTab = cur.ws ? avail.find((tv) => tv.id === cur.ws) : undefined;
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
        <section className="ipsec" aria-label={t('Description')}>
          <div className="iph">{t('Description')}</div>
          {i.body ? (
            <div className="ipdesc">{i.body}</div>
          ) : (
            <div className="ipdesc ipnone">{t('No description yet')}</div>
          )}
        </section>
        <SubTasks board={board} issue={i} />
        <Relations board={board} issue={i} />
        <div className="iptabs" role="tablist" aria-label={t('Task')}>
          {TABS.map((tv) => {
            const off = !!tv.ws && !avail.some((a) => a.id === tv.ws);
            return (
              <button
                key={tv.id}
                type="button"
                role="tab"
                aria-selected={tv.id === cur.id}
                disabled={off}
                title={off ? (ws ? NO_TAB[tv.id] : t('Not dispatched yet; no agent')) : undefined}
                onClick={() => setTab(tv.id)}
              >
                {tv.label}
              </button>
            );
          })}
        </div>
        <div
          className={cur.id === 'activity' ? 'ipbody ipact' : 'ipbody'}
          role="tabpanel"
          aria-label={cur.label}
        >
          {cur.id === 'activity' ? (
            <div className="rlist">
              <ActivityList board={board} list={[i]} limit={30} />
            </div>
          ) : ws && wsTab ? (
            <WorkspaceTabBody
              key={`${ws.id}-${wsTab.id}`}
              tab={wsTab}
              issueId={i.id}
              workspaceId={ws.id}
            />
          ) : (
            <div className="ipempty">{ws ? NO_TAB[cur.id] : t('Not dispatched yet; no agent')}</div>
          )}
        </div>
      </div>
      <Side board={board} issue={i} ws={ws} onPickWs={setWid} />
    </div>
  );
}

/** Project / requirement / ID, each a link; on the right Back to the board panel (the board with this task's panel) and ⋯. */
function Crumb({ board, issue: i }: { board: Board; issue: Issue }) {
  const s = useUrlState();
  const p = projectById(board, i.project_id);
  const space = (board.spaces ?? []).find((x) => x.key === i.space);
  const id = taskId(i) || i.key || '';
  return (
    <div className="ipcrumb">
      <nav aria-label={t('Location')}>
        {space ? (
          <>
            <Link
              href={`/?space=${encodeURIComponent(space.key)}`}
              title={t('Project {name}', { name: space.name })}
            >
              {space.name}
            </Link>
            {' / '}
          </>
        ) : null}
        {p ? (
          <Link href={`/project?id=${encodeURIComponent(p.id)}`} title={t('Requirement')}>
            {projectName(p)}
          </Link>
        ) : (
          <Link href="/inbox" title={t('Not under a requirement yet')}>
            {t('Unsorted')}
          </Link>
        )}
        {id ? (
          <>
            {' / '}
            <Link
              className="ipcur"
              href={issuePageHref(i.id, s)}
              title={t('{id} (link can be copied)', { id })}
            >
              {id}
            </Link>
          </>
        ) : null}
      </nav>
      <span className="ipnav">
        <Link
          href={issuePanelHref(i.id, s)}
          title={t("Back to the board, with this task's side panel open")}
        >
          {t('⤡ Back to the board panel')}
        </Link>
        {' · '}
        <More issue={i} />
      </span>
    </div>
  );
}

/** ⋯: the panel's other actions (Open in Claude, Stop, Link a doc, Archive). */
function More({ issue: i }: { issue: Issue }) {
  const { pick, openDoc, fixture } = useShell();
  const act = useAction(fixture);
  const openUrl = safeUrl(i.workspaces.find((w) => safeUrl(w.open_url))?.open_url);
  const live = i.workspaces.filter(isLiveRun);
  const run = (v: string) => {
    if (v === 'claude' && openUrl) window.location.href = openUrl;
    if (v === 'stop')
      void act(() => Promise.all(live.map((w) => stopRun(w.run!.id))), {
        ok: live.length > 1 ? t('Stopped {n} runs', { n: live.length }) : t('Stopped'),
      });
    if (v === 'doc') openDoc({ issue_id: i.id });
    if (v === 'archive')
      void act(() => patchIssue(i.id, { archived: !i.archived }), {
        ok: i.archived ? t('Unarchived') : t('Archived'),
        optimistic: (b) => withIssue(b, i.id, { archived: !i.archived }),
      });
  };
  return (
    <button
      type="button"
      className="ipmore"
      aria-label={t('More actions')}
      title={t('More actions')}
      aria-haspopup="dialog"
      onClick={(e) =>
        pick({
          anchor: el(e),
          title: t('More actions'),
          search: false,
          groups: [
            {
              items: [
                ...(openUrl ? [{ value: 'claude', label: t('Open in Claude') }] : []),
                ...(live.length
                  ? [
                      {
                        value: 'stop',
                        label:
                          live.length > 1
                            ? t('Stop {n} runs', { n: live.length })
                            : t('Stop the run'),
                      },
                    ]
                  : []),
                { value: 'doc', label: t('Link a doc or design…') },
                { value: 'archive', label: i.archived ? t('Unarchive') : t('Archive') },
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

/** + Subtask / 🔗 Link a task / ▶ Dispatch an agent. */
function Actions({ board, issue: i }: { board: Board; issue: Issue }) {
  const { openNew, openDispatch } = useShell();
  const pk = useIssuePickers(board);
  const can = !!board.capabilities?.dispatch;
  return (
    <div className="ipacts">
      <button
        type="button"
        className="ipbtn"
        onClick={() => openNew({ parent_id: i.id, project_id: i.project_id ?? undefined })}
      >
        {t('+ Subtask')}
      </button>
      <button
        type="button"
        className="ipbtn"
        onClick={(e) => pk.relation(el(e), i)}
        aria-haspopup="dialog"
      >
        {t('🔗 Link a task')}
      </button>
      <button
        type="button"
        className="ipbtn"
        onClick={() => openDispatch(i.id)}
        disabled={!can}
        title={
          can
            ? undefined
            : t('No repo or runner found on this machine; dispatching is not possible for now')
        }
      >
        {t('▶ Dispatch an agent')}
      </button>
    </div>
  );
}

/** Subtasks: done count, the bar, one row per child (type, ID, title, status, agent) like the requirement page. */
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
    <section className="ipsec" aria-label={t('Subtasks')}>
      <div className="iph iphr">
        <span>{t('Subtasks')}</span>
        <span className="ipcount">
          {kids.length ? t('{done}/{n} done', { done, n: kids.length }) : t('No subtasks')}
        </span>
      </div>
      <div
        className="rbar ipbar"
        role="img"
        aria-label={t('Done {done} · In progress {doing} · To do {todo}', { done, doing, todo })}
      >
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
                <Link
                  className="ipkey"
                  href={issuePageHref(k.id, s)}
                  title={t('Open {v0}', { v0: kid || titleText(k.title) })}
                >
                  {kid || '—'}
                </Link>
                <span className="ipst-t">
                  <IssueTitle title={k.title} />
                </span>
                <span>
                  <StatusChip col={k.column} onClick={(e) => pk.column(el(e), k)} />
                </span>
                <span className="ipag">
                  {w ? (
                    <AgentAvatar ws={w} />
                  ) : (
                    <span
                      className="h1noag"
                      title={t('No agent yet')}
                      aria-label={t('No agent yet')}
                    />
                  )}
                </span>
              </div>
            );
          })}
        </div>
      ) : null}
    </section>
  );
}

/** Linked tasks, only when the task has links (the 🔗 button adds them). */
function Relations({ board, issue: i }: { board: Board; issue: Issue }) {
  const s = useUrlState();
  const rels = (i.relations ?? []).map((r) => ({ r, x: issueById(board, r.issue_id) }));
  if (!rels.length) return null;
  const LABEL: Record<string, string> = {
    blocks: t('Blocks'),
    blocked_by: t('Blocked by'),
    related: t('Related'),
    duplicate: t('Duplicate'),
  };
  return (
    <section className="ipsec" aria-label={t('Linked tasks')}>
      <div className="iph iphr">
        <span>{t('Linked tasks')}</span>
        <span className="ipcount">{t('{n} links', { n: rels.length })}</span>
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

const ST_TEXT: Record<string, string> = {
  get todo() {
    return t('To do');
  },
  get attention() {
    return t('Needs you');
  },
  get running() {
    return t('In progress');
  },
  get review() {
    return t('In review');
  },
  get done() {
    return t('Complete');
  },
};

/** Right 340 px: the status dropdown and where the state came from, the Details box, created / updated / by. */
function Side({
  board,
  issue: i,
  ws,
  onPickWs,
}: {
  board: Board;
  issue: Issue;
  ws: Workspace | undefined;
  onPickWs: (id: string) => void;
}) {
  const s = useUrlState();
  const pk = useIssuePickers(board);
  const { pick } = useShell();
  const p = projectById(board, i.project_id);
  const parent = issueById(board, i.parent_id);
  const tags = issueTags(board, i);
  const cat = categoryOf(i);
  const prog = agentProgress(i);
  const prs = issuePrs(i);
  const src =
    i.state_source === 'hook' || i.state_source === 'agent'
      ? STATE_SOURCE_LABEL[i.state_source]
      : i.state_guessed
        ? STATE_SOURCE_LABEL.inferred
        : '';
  const by = (x: string | null | undefined) =>
    x && x !== 'user' && x !== 'default'
      ? (CAT_SOURCE_LABEL[x as keyof typeof CAT_SOURCE_LABEL] ?? x)
      : '';
  const model = ws ? ws.model || ws.run?.model || '' : '';
  const mark = agentMark(model);
  const who =
    i.created_by === 'user'
      ? t('created by you')
      : i.state_source === 'hook'
        ? t('created automatically by a hook')
        : i.state_source === 'agent'
          ? t('created automatically by an agent')
          : t('created automatically by Agent Hub');
  const pickWs = (anchor: HTMLElement) =>
    pick({
      anchor,
      title: t('Whose conversation and changes to show'),
      search: false,
      groups: [
        {
          items: i.workspaces.map((w) => ({
            value: w.id,
            label: `${w.model || w.run?.model || t('Unknown model')} · ${WS_KIND[w.source] ?? w.source}`,
            sub: w.id === ws?.id ? t('current') : w.live ? t('running') : '',
          })),
        },
      ],
      onPick: onPickWs,
    });
  const agent = ws ? (
    <>
      {mark && hasAgentLogo(mark.vendor) ? (
        <AgentLogo vendor={mark.vendor} size={22} />
      ) : (
        <AgentAvatar ws={ws} />
      )}
      <span className="ipagname">
        {model || t('Unknown model')} · {WS_KIND[ws.source] ?? ws.source}
      </span>
    </>
  ) : (
    <>
      <span className="h1noag" />
      <span className="ipagname ipnone">{t('Not dispatched yet')}</span>
    </>
  );
  return (
    <aside className="ipside" aria-label={t('Task details')}>
      <div className="ipchips">
        <button
          type="button"
          className="ipstat"
          data-col={i.column}
          onClick={(e) => pk.column(el(e), i)}
          aria-haspopup="dialog"
          title={
            i.column_source === 'manual'
              ? t('A column you set by hand (click to change)')
              : t('Follows automatic (click to change)')
          }
        >
          {ST_TEXT[i.column] ?? i.column}
          {i.archived ? t(' · archived') : ''} ▾
        </button>
        {src ? (
          <span
            className="ipsrc"
            title={
              i.state_guessed
                ? t('Not reported; the status is inferred from records')
                : t('The status is reported by the conversation itself, not inferred from records')
            }
          >
            {src}
          </span>
        ) : null}
      </div>
      <div className="ipbox">
        <div className="ipboxh">{t('Details')}</div>
        <div className="ipf">
          <span>{t('Agent')}</span>
          {i.workspaces.length > 1 ? (
            <button
              type="button"
              className="ipv ipagent ipclick"
              onClick={(e) => pickWs(el(e))}
              aria-haspopup="dialog"
              title={t('This task has {n} agents; click to switch', { n: i.workspaces.length })}
            >
              {agent}
            </button>
          ) : (
            <span className="ipv ipagent">{agent}</span>
          )}
        </div>
        <div className="ipf">
          <span>{t('Type')}</span>
          <span className="ipv">
            <CategoryChip cat={cat.cat} onClick={(e) => pk.category(el(e), i)} />
            {by(cat.src) ? (
              <span className="ipby">
                {cat.src === 'agent' ? t('chosen by the agent') : by(cat.src)}
              </span>
            ) : null}
          </span>
        </div>
        <div className="ipf">
          <span>{t('Priority')}</span>
          <span className="ipv">
            <PrioChip p={i.priority} onClick={(e) => pk.priority(el(e), i)} />
            {i.priority_source === 'agent' ? (
              <span className="ipby">{t('chosen by the agent')}</span>
            ) : null}
          </span>
        </div>
        <div className="ipf">
          <span>{t('Progress')}</span>
          <span className="ipv" title={prog?.title}>
            {prog ? (
              <>
                <span
                  className="ipprog"
                  role="progressbar"
                  aria-valuenow={prog.pct}
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-label={t('Progress reported by the agent')}
                >
                  <span style={{ width: `${prog.pct}%` }} />
                </span>{' '}
                {prog.label}
              </>
            ) : (
              <span className="ipnone">{t('The agent has not reported progress yet')}</span>
            )}
          </span>
        </div>
        <div className="ipf">
          <span>{t('Tags')}</span>
          <span className="ipv ipvals">
            {tags.map((tv) => (
              <TagChip key={tv.id} name={tv.name} color={tv.color} />
            ))}
            <button
              type="button"
              className={tags.length ? 'ipedit' : 'ipedit ipshow'}
              onClick={(e) => pk.tags(el(e), i)}
              aria-haspopup="dialog"
            >
              {t('+ Tag')}
            </button>
            {i.tags_source === 'agent' ? (
              <span className="ipby">{t('chosen by the agent')}</span>
            ) : null}
          </span>
        </div>
        <div className="ipf">
          <span>{t('Estimate')}</span>
          <span className="ipv">
            <EstimateEdit issue={i} />
          </span>
        </div>
        <div className="ipf">
          <span>{t('Requirement')}</span>
          <span className="ipv">
            {p ? (
              <Link
                className="ipplain"
                href={`/project?id=${encodeURIComponent(p.id)}`}
                title={t('Open the requirement page')}
              >
                {projectName(p)}
              </Link>
            ) : (
              t('Unsorted')
            )}
            <button
              type="button"
              className="ipedit"
              onClick={(e) => pk.project(el(e), i)}
              aria-haspopup="dialog"
              title={t('Change requirement')}
            >
              {t('Change')}
            </button>
          </span>
        </div>
        <div className="ipf">
          <span>{t('Parent task')}</span>
          <span className="ipv">
            {parent ? (
              <Link className="ipplain" href={issuePageHref(parent.id, s)}>
                {taskId(parent) ? `${taskId(parent)} ` : ''}
                <IssueTitle title={parent.title} />
              </Link>
            ) : (
              t('None')
            )}
            <button
              type="button"
              className="ipedit"
              onClick={(e) => pk.parent(el(e), i)}
              aria-haspopup="dialog"
            >
              {parent ? t('Change') : t('Set')}
            </button>
          </span>
        </div>
        <div className="ipf">
          <span>PR</span>
          <span className="ipv ipprs">
            {prs.length
              ? prs.map((x) => (
                  <span key={x.url}>
                    <a
                      className="ippr"
                      href={safeUrl(x.url)}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      #{x.number}
                    </a>{' '}
                    {x.state === 'MERGED'
                      ? t('Merged')
                      : x.state === 'CLOSED'
                        ? t('Closed')
                        : prStatusText(x)}
                  </span>
                ))
              : t('No PR yet')}
          </span>
        </div>
      </div>
      <div className="ipfoot">
        {[
          i.created_at ? t('Created {v0}', { v0: mmdd(i.created_at) }) : '',
          i.last_at ? t('Updated {v0}', { v0: ago(i.last_at, board.now) }) : '',
          who,
        ]
          .filter(Boolean)
          .join(' · ')}
      </div>
    </aside>
  );
}
