'use client';

import { IconButton, useSkin, useToast } from '@agent-hub/ui';
import type { Board, Issue, Workspace } from '@shared/types';
import Link from 'next/link';
import { type MouseEvent, type ReactNode, useState } from 'react';

import { AgentLogo, hasAgentLogo } from '@/components/AgentLogo';
import { useShell } from '@/components/shell-context';
import { useIssuePickers } from '@/features/issues/pickers';
import { t } from '@/i18n';
import { deleteRelation, stopRun, undoAutofile } from '@/lib/api';
import {
  agentProgress,
  ago,
  claimText,
  colLabel,
  handlingWorkspace,
  hhmm,
  isAutoMember,
  issueById,
  issuePrs,
  issueTags,
  projectById,
  projectName,
  RELATION_LABEL,
  withIssue,
  WS_KIND,
  wsMark,
} from '@/lib/board';
import { CAT_SOURCE_LABEL, categoryOf } from '@/lib/hierarchy';
import { useAction } from '@/lib/mutations';
import { useRunLog } from '@/lib/queries';
import {
  AgentAvatar,
  AgentSet,
  IssueTitle,
  PrioChip,
  StateSource,
  TagChip,
  useToneColor,
} from '@/views/bits';

import { CategoryChip } from '../hierarchy/bits';
import { EstimateEdit } from '../hierarchy/EstimateEdit';
import { copyText } from '../workspace-tabs/bits';
import { PrCard } from './PrCard';
import { PrList } from './PrList';

/** After a value: ✦ when the task's agent set it (set_meta); other sources say where it came from. */
function BySource({ src }: { src: string | null | undefined }) {
  if (!src || src === 'user') return null;
  if (src === 'agent') return <AgentSet src={src} />;
  const tv = CAT_SOURCE_LABEL[src as keyof typeof CAT_SOURCE_LABEL] ?? src;
  return (
    <span className="bytag" title={t('Source: {t}', { t: tv })}>
      {tv}
    </span>
  );
}

const issueHref = (id: string) => `/?issue=${encodeURIComponent(id)}`;

/** A text action in a row or a box title: `.linkbtn` (board-v2) / md-text-button (material3). */
export function LinkAction({
  children,
  onClick,
  title,
  disabled,
  trailingIcon,
}: {
  children: ReactNode;
  onClick: (e: MouseEvent<HTMLElement>) => void;
  title?: string;
  disabled?: boolean;
  trailingIcon?: string;
}) {
  const m3 = useSkin() === 'material3';
  if (m3)
    return (
      <md-text-button
        onClick={onClick}
        title={title}
        disabled={disabled}
        trailing-icon={trailingIcon ? true : undefined}
      >
        {children}
        {trailingIcon ? (
          <span className="sym" slot="icon" aria-hidden="true">
            {trailingIcon}
          </span>
        ) : null}
      </md-text-button>
    );
  return (
    <button type="button" className="linkbtn" onClick={onClick} title={title} disabled={disabled}>
      {children}
      {trailingIcon ? ' ▾' : ''}
    </button>
  );
}

const el = (e: MouseEvent<HTMLElement>) => e.currentTarget as HTMLElement;

/** One row under the title (design R4): the status pill (the column picker), where the state comes from, and on the
 *  right the agent's own progress with a thin bar. */
export function PanelStatus({ board, issue: i }: { board: Board | undefined; issue: Issue }) {
  const pk = useIssuePickers(board);
  const prog = agentProgress(i);
  return (
    <div className="pstat">
      <button
        type="button"
        className="stpill"
        data-col={i.column}
        onClick={(e) => pk.column(el(e), i)}
        aria-haspopup="dialog"
        aria-label={t('Status: {v0}', { v0: colLabel(i.column) })}
        title={i.column_source === 'manual' ? t('Column: locked') : t('Column: auto')}
      >
        {colLabel(i.column)}
        {i.archived ? t(' · archived') : ''} ▾
      </button>
      <StateSource source={i.state_source} guessed={i.state_guessed} />
      {prog ? (
        <span className="pprog" title={prog.title}>
          {prog.label}
          <span
            className="pbar"
            role="progressbar"
            aria-valuenow={prog.pct}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-label={t('Agent progress')}
          >
            <span style={{ width: `${prog.pct}%` }} />
          </span>
        </span>
      ) : null}
    </div>
  );
}

const CLAIM_AGENT: Record<string, string> = { codex: 'Codex', claude: 'Claude', gemini: 'Gemini' };

/** The agent's last status sentence, with when and who (design R4): its newest claim with text, else the task's
 *  latest step. The whole claim line is the tooltip; every earlier one is in the Activity tab. */
export function LatestProgress({ board, issue: i }: { board: Board | undefined; issue: Issue }) {
  const c = [...(i.claims ?? [])]
    .sort((a, z) => (z.updated_at ?? 0) - (a.updated_at ?? 0))
    .find((x) => x.text);
  const text = c?.text || i.last_step || '';
  if (!text) return null;
  const now = board?.now ?? c?.updated_at ?? 0;
  const head = [
    t('Latest progress'),
    c?.updated_at ? ago(c.updated_at, now) : '',
    c ? (CLAIM_AGENT[c.agent] ?? 'agent') : '',
  ]
    .filter(Boolean)
    .join(' · ');
  return (
    <div className="plast" title={c ? claimText(c, now) : undefined}>
      <div className="plast-h">{head}</div>
      <div className="plast-t">{text}</div>
    </div>
  );
}

/** Details as a compact two-column grid (design R4): Owner, Type, Priority, Tags, Requirement, PR. */
export function PanelDetails({ board, issue: i }: { board: Board | undefined; issue: Issue }) {
  const pk = useIssuePickers(board);
  const { fixture } = useShell();
  const act = useAction(fixture);
  const p = projectById(board, i.project_id);
  const auto = isAutoMember(board, i);
  const aiFiled = !!p && i.membership?.source === 'ai';
  const undoAi = () =>
    act(() => undoAutofile(i.id), {
      ok: t('Back in Unsorted'),
      optimistic: (b) =>
        withIssue(b, i.id, {
          project_id: null,
          membership: { source: 'inbox', evidence: '', locked: false },
        }),
    });
  const ws = handlingWorkspace(i);
  const mark = wsMark(ws);
  const tags = issueTags(board, i);
  const cat = categoryOf(i);
  const prs = issuePrs(i);
  return (
    <div className="pgrid">
      <div className="row">
        <span>{t('Owner')}</span>
        <span className="vals powner">
          {ws ? (
            <>
              {mark && hasAgentLogo(mark.vendor) ? (
                <AgentLogo vendor={mark.vendor} size={22} />
              ) : (
                <AgentAvatar ws={ws} />
              )}
              <span className="pown-t">
                {ws.model || ws.run?.model || t('Unknown model')} · {WS_KIND[ws.source] ?? ws.source}
              </span>
            </>
          ) : (
            <span className="pnone">{t('Not dispatched')}</span>
          )}
        </span>
      </div>
      <div className="row">
        <span>{t('Type')}</span>
        <span className="vals">
          <CategoryChip cat={cat.cat} onClick={(e) => pk.category(el(e), i)} />
          <BySource src={cat.src === 'default' ? null : cat.src} />
        </span>
      </div>
      <div className="row">
        <span>{t('Priority')}</span>
        <span className="vals">
          <PrioChip p={i.priority} onClick={(e) => pk.priority(el(e), i)} />
          <BySource src={i.priority_source} />
        </span>
      </div>
      <div className="row">
        <span>{t('Tags')}</span>
        <span className="vals">
          {tags.map((tv) => (
            <TagChip key={tv.id} name={tv.name} color={tv.color} />
          ))}
          <BySource src={i.tags_source} />
          <span className={tags.length ? 'pedit' : undefined}>
            <LinkAction onClick={(e) => pk.tags(el(e), i)}>{t('+ Tag')}</LinkAction>
          </span>
        </span>
      </div>
      <div className="row">
        <span>{t('Requirement')}</span>
        <span className="vals">
          {p ? (
            <Link
              className="plain"
              href={`/project?id=${encodeURIComponent(p.id)}`}
              title={t('Open requirement')}
            >
              {projectName(p)}
            </Link>
          ) : (
            t('Unsorted')
          )}
          <span className="pedit">
            <LinkAction onClick={(e) => pk.project(el(e), i)} title={t('Change requirement')}>
              {t('Change')}
            </LinkAction>
          </span>
          {aiFiled ? (
            <>
              <span className="tag ai" title={i.membership.evidence}>
                {t('Filed by AI')}
              </span>
              <LinkAction onClick={undoAi} title={t("Back to Unsorted; AI won't file it again")}>
                {t('Undo')}
              </LinkAction>
            </>
          ) : auto ? (
            <span className="tag">
              {t('Auto-filed ·')} {i.membership.evidence || t('rule')}
            </span>
          ) : null}
          {i.membership?.locked ? <span className="tag lock">{t('Locked')}</span> : null}
        </span>
      </div>
      <div className="row">
        <span>PR</span>
        <span className="vals">
          {prs.length ? (
            <PrList prs={prs} linkClass="plain" />
          ) : (
            <span className="pnone">{t('No PR yet')}</span>
          )}
        </span>
      </div>
    </div>
  );
}

const MORE_KEY = 'agent-hub.panel-more';
function readMore(): boolean {
  try {
    return localStorage.getItem(MORE_KEY) === '1';
  } catch {
    return false;
  }
}

/** "More" (design R4): the fields used less often (repo, parent task, estimate, relations, docs), closed until
 *  opened; the choice is remembered in this browser. */
export function PanelMore({ board, issue: i }: { board: Board | undefined; issue: Issue }) {
  const m3 = useSkin() === 'material3';
  const pk = useIssuePickers(board);
  const { openDoc } = useShell();
  // read on the client only: the panel is never part of the static export's first paint
  const [open, setOpen] = useState(() => typeof window !== 'undefined' && readMore());
  const parent = issueById(board, i.parent_id);
  const muted = { color: m3 ? 'var(--md-sys-color-on-surface-variant)' : 'var(--ter)' };
  const toggle = () =>
    setOpen((o) => {
      try {
        localStorage.setItem(MORE_KEY, o ? '0' : '1');
      } catch {
        /* private mode */
      }
      return !o;
    });
  return (
    <div className="pmore">
      <button type="button" className="pmore-b" aria-expanded={open} onClick={toggle}>
        <span aria-hidden="true">{open ? '⌃' : '⌄'}</span>{' '}
        {t('More (repo, parent task, estimate, relations)')}
      </button>
      {open ? (
        <div className="pgrid pmore-c">
          <div className="row">
            <span>{t('Repo')}</span>
            <span>{i.repo || '—'}</span>
          </div>
          <div className="row">
            <span>{t('Parent task')}</span>
            <span className="vals">
              {parent ? (
                <Link className="plain" href={issueHref(parent.id)}>
                  {parent.key ? `${parent.key} ` : ''}
                  <IssueTitle title={parent.title} />
                </Link>
              ) : (
                t('None')
              )}
              <LinkAction onClick={(e) => pk.parent(el(e), i)}>
                {parent ? t('Change') : t('Set')}
              </LinkAction>
            </span>
          </div>
          <div className="row">
            <span>{t('Estimate')}</span>
            <span>
              <EstimateEdit issue={i} />
              {typeof i.estimate === 'number' ? null : (
                <span className="hint-inline"> {t('Story points, summed per requirement')}</span>
              )}
            </span>
          </div>
          {i.derived_from ? (
            <div className="row">
              <span>{t('Spawned from')}</span>
              <span>
                {i.derived_from}
                {t(' (no shared branch, PR or ticket)')}
              </span>
            </div>
          ) : null}
          {i.collapsed ? (
            <div className="row">
              <span>{t('Folded')}</span>
              <span>
                {i.collapsed.count} {t(' one-off Codex runs without a branch; the latest')}{' '}
                {i.workspaces.length} {t('are listed below')}
              </span>
            </div>
          ) : null}
          <TreeAndRelations board={board} issue={i} />
          <div className="box">
            <h3>
              {t('Docs and designs')}
              <LinkAction onClick={() => openDoc({ issue_id: i.id })}>{t('+ Link')}</LinkAction>
            </h3>
            {i.docs.length ? (
              i.docs.map((d) => (
                <div className="step" key={d.id}>
                  <Link className="plain" href={`/doc?id=${encodeURIComponent(d.id)}`}>
                    {d.title}
                  </Link>
                </div>
              ))
            ) : (
              <div className="step" style={muted}>
                {t('No docs yet')}
              </div>
            )}
          </div>
        </div>
      ) : null}
    </div>
  );
}

/** Everything between the title and the tabs: status row, latest progress, details, More. */
export function PanelRows({ board, issue }: { board: Board | undefined; issue: Issue }) {
  return (
    <>
      <PanelStatus board={board} issue={issue} />
      <LatestProgress board={board} issue={issue} />
      <PanelDetails board={board} issue={issue} />
      <PanelMore board={board} issue={issue} />
    </>
  );
}

/** Subtasks and Relations boxes; when the issue has neither, one compact row with both "+" actions. */
export function TreeAndRelations({ board, issue: i }: { board: Board | undefined; issue: Issue }) {
  const m3 = useSkin() === 'material3';
  const tone = useToneColor();
  const { openNew, fixture } = useShell();
  const act = useAction(fixture);
  const pk = useIssuePickers(board);
  const kids = (i.children ?? []).map((id) => issueById(board, id)).filter((x): x is Issue => !!x);
  const rels = (i.relations ?? []).map((r) => ({ r, x: issueById(board, r.issue_id) }));
  const dot = (c: string) =>
    tone(c === 'done' ? 'ok' : c === 'attention' ? 'warn' : c === 'running' ? 'blue' : 'none');
  const addKid = () => openNew({ parent_id: i.id, project_id: i.project_id ?? undefined });
  if (!kids.length && !rels.length)
    return (
      <div className="row">
        <span>{t('Relations')}</span>
        <span>
          {t('None')} <LinkAction onClick={addKid}>{t('+ Subtask')}</LinkAction>{' '}
          <LinkAction onClick={(e) => pk.relation(el(e), i)}>{t('+ Relation')}</LinkAction>
        </span>
      </div>
    );
  return (
    <>
      <div className="box">
        <h3>
          {kids.length ? t('Subtasks {n}', { n: kids.length }) : t('Subtasks')}
          <LinkAction onClick={addKid}>{t('+ Subtask')}</LinkAction>
        </h3>
        {kids.length ? (
          kids.map((k) => (
            <Link key={k.id} className="sub" href={issueHref(k.id)}>
              <span className="dot" style={{ background: dot(k.column) }} />
              <span className="st">{k.title}</span>
              <span className="tag">{colLabel(k.column)}</span>
              {m3 ? <md-ripple /> : null}
            </Link>
          ))
        ) : (
          <div
            className="step"
            style={{ color: m3 ? 'var(--md-sys-color-on-surface-variant)' : 'var(--ter)' }}
          >
            {t('No subtasks')}
          </div>
        )}
      </div>
      <div className="box">
        <h3>
          {t('Relations')}
          <LinkAction onClick={(e) => pk.relation(el(e), i)}>{t('+ Relation')}</LinkAction>
        </h3>
        {rels.length ? (
          rels.map(({ r, x }) => (
            <div className="rel" key={r.id}>
              <span className="rt">{RELATION_LABEL[r.type] ?? r.type}</span>
              {x ? (
                <Link href={issueHref(x.id)}>
                  <IssueTitle title={x.title} />
                </Link>
              ) : (
                <span style={{ flex: 1 }}>{r.issue_id}</span>
              )}
              {x ? <span className="tag">{colLabel(x.column)}</span> : null}
              {m3 ? (
                <IconButton
                  icon="close"
                  label={t('Remove relation')}
                  className="x"
                  onClick={() => act(() => deleteRelation(r.id), { ok: t('Relation removed') })}
                />
              ) : (
                <button
                  type="button"
                  className="x"
                  title={t('Remove relation')}
                  aria-label={t('Remove relation')}
                  onClick={() => act(() => deleteRelation(r.id), { ok: t('Relation removed') })}
                >
                  ✕
                </button>
              )}
            </div>
          ))
        ) : (
          <div
            className="step"
            style={{ color: m3 ? 'var(--md-sys-color-on-surface-variant)' : 'var(--ter)' }}
          >
            {t('No relations')}
          </div>
        )}
      </div>
    </>
  );
}

const RUN_STATE: Record<string, string> = {
  get queued() {
    return t('Queued');
  },
  get running() {
    return t('Running');
  },
  get done() {
    return t('Done');
  },
  get failed() {
    return t('Failed');
  },
  get stopped() {
    return t('Stopped');
  },
  get awaiting_approval() {
    return t('Waiting for approval');
  },
};
const LOG_KIND: Record<string, string> = {
  text: 'agent',
  get tool() {
    return t('Tool');
  },
  get result() {
    return t('Result');
  },
  get error() {
    return t('Error');
  },
  get system() {
    return t('System');
  },
};

function RunLog({ runId }: { runId: string }) {
  const q = useRunLog(runId);
  if (q.isPending) return <div className="runlog">{t('Loading…')}</div>;
  if (q.error) return <div className="runlog">{q.error.message}</div>;
  const log = q.data?.log ?? [];
  return (
    <div className="runlog" role="log" aria-label={t('Run log')} aria-live="polite">
      {log.length ? (
        log.map((l, n) => (
          <div className={`ll ${l.kind}`} key={n}>
            <b>{LOG_KIND[l.kind] ?? l.kind}</b>
            {l.text}
          </div>
        ))
      ) : (
        <div className="ll system">{t('No output yet')}</div>
      )}
    </div>
  );
}

/**
 * Under each workspace of the Conversation tab: the run line, what it last did, and the actions (Stop / Message /
 * Run log for hub runs, Move to… for every conversation). The tabs are the panel's own now (design R4); with several
 * workspaces "Chat on the board" picks the one the panel's tabs follow.
 */
export function WorkspaceExtras({
  board,
  issue,
  w,
  overview,
  onMessage,
  onChat,
  current,
}: {
  board: Board | undefined;
  issue: Issue;
  w: Workspace;
  overview: ReactNode;
  onMessage: (w: Workspace) => void;
  /** Shows this workspace's conversation (only offered when the task has several). */
  onChat?: () => void;
  /** The panel's tabs follow this workspace. */
  current?: boolean;
}) {
  const m3 = useSkin() === 'material3';
  const { fixture, openHandover } = useShell();
  const act = useAction(fixture);
  const pk = useIssuePickers(board);
  const toast = useToast();
  const [log, setLog] = useState(false);
  const run = w.run;
  const live = run && (run.state === 'running' || run.state === 'queued');
  const from = run?.handover;
  // the newest run that took this conversation's work over
  const to = issue.workspaces
    .filter((x) => x.run?.handover?.wid === w.id)
    .sort((a, z) => z.run!.handover!.at - a.run!.handover!.at)[0];
  const stop = () => run && act(() => stopRun(run.id), { ok: t('Stopped') });
  const copyResume = async () =>
    (await copyText(w.resume ?? ''))
      ? toast.show(t('Copied. Paste it into a terminal'), 'ok')
      : toast.show(w.resume ?? '', 'error');
  const btn = (
    label: string,
    onClick: (e: MouseEvent<HTMLElement>) => void,
    danger = false,
    pressed?: boolean,
  ) =>
    m3 ? (
      <md-outlined-button
        class={danger ? 'm3-danger' : undefined}
        onClick={onClick}
        aria-pressed={pressed}
      >
        {label}
      </md-outlined-button>
    ) : (
      <button
        type="button"
        className={danger ? 'btn sm danger' : 'btn sm'}
        onClick={onClick}
        aria-pressed={pressed}
      >
        {label}
      </button>
    );
  return (
    <>
      {run ? (
        <div className="runline">
          <b>{RUN_STATE[run.state] ?? run.state}</b>·{' '}
          {run.budget_usd != null
            ? run.cost_usd != null
              ? `$${run.cost_usd.toFixed(2)} / $${run.budget_usd}`
              : t('Budget ${budget_usd}', { budget_usd: run.budget_usd })
            : run.cost_usd != null
              ? t('${v0} / no cap', { v0: run.cost_usd.toFixed(2) })
              : t('No budget cap')}
          {run.permission_mode
            ? ` · ${run.permission_mode === 'approve' ? t('approve (one by one)') : run.permission_mode}`
            : ''}
          {run.started_at ? t(' · started {v0}', { v0: hhmm(run.started_at) }) : ''}
          {run.error ? (
            <span style={{ color: m3 ? 'var(--md-sys-color-error)' : 'var(--red)' }}>
              {' '}
              · {run.error}
            </span>
          ) : null}
        </div>
      ) : null}
      {from ? (
        <div className="runline">{t('Handed over from {who} · {at}', { who: from.who, at: hhmm(from.at) })}</div>
      ) : null}
      {to?.run?.handover ? (
        <div className="runline">
          {t('Handed over to {who} · {at}', { who: to.model, at: hhmm(to.run.handover.at) })}
        </div>
      ) : null}
      <PrCard board={board} w={w} onMessage={onMessage} />
      {overview}
      <div className="wsact">
        {live ? btn(t('Stop'), stop, true) : null}
        {run ? btn(t('Send a message'), () => onMessage(w)) : null}
        {run
          ? btn(
              m3 ? t('Run log') : log ? t('Run log ▴') : t('Run log ▾'),
              () => setLog((x) => !x),
              false,
              log,
            )
          : null}
        {w.resume && !w.live ? btn(t('Copy terminal command'), () => void copyResume()) : null}
        {onChat ? btn(t('Chat on the board'), onChat, false, !!current) : null}
        {board?.capabilities?.dispatch && !w.parent_title
          ? btn(t('Hand over…'), () => openHandover(w.id))
          : null}
        {btn(t('Move to…'), (e) => pk.move(el(e), issue, w))}
      </div>
      {run && log ? <RunLog runId={run.id} /> : null}
    </>
  );
}
