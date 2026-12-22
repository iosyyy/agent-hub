'use client';

import { IconButton, useSkin } from '@agent-hub/ui';
import type { Board, Issue, Workspace } from '@shared/types';
import Link from 'next/link';
import { type MouseEvent, type ReactNode, useState } from 'react';

import { useShell } from '@/components/shell-context';
import { useIssuePickers } from '@/features/issues/pickers';
import { workspaceTabs } from '@/features/workspace-tabs';
import { t } from '@/i18n';
import { deleteRelation, stopRun, undoAutofile } from '@/lib/api';
import {
  claimText,
  colLabel,
  hhmm,
  isAutoMember,
  issueById,
  issueTags,
  projectById,
  projectName,
  RELATION_LABEL,
  SOURCE_LABEL,
  STATE_SOURCE_LABEL,
  withIssue,
} from '@/lib/board';
import { CAT_SOURCE_LABEL, categoryOf } from '@/lib/hierarchy';
import { useAction } from '@/lib/mutations';
import { useRunLog } from '@/lib/queries';
import { IssueTitle, PrioChip, TagChip, useToneColor } from '@/views/bits';

import { CategoryChip } from '../hierarchy/bits';
import { EstimateEdit } from '../hierarchy/EstimateEdit';

/** "chosen by the agent" after a value the task's agent picked itself (set_meta); other sources say where it came from. */
function BySource({ src }: { src: string | null | undefined }) {
  if (!src || src === 'user') return null;
  const tv = CAT_SOURCE_LABEL[src as keyof typeof CAT_SOURCE_LABEL] ?? src;
  return (
    <span
      className="bytag"
      title={
        src === 'agent'
          ? t("Set by the agent; your change locks it")
          : t('Source: {t}', { t: tv })
      }
    >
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

/** Status (column control), Priority, Tags, Requirement, Parent task rows of the panel, plus Latest step. Board design B moved the card's
 *  auto-filed / pinned by hand / status inferred tags and the running card's last step here. */
export function PanelRows({ board, issue: i }: { board: Board | undefined; issue: Issue }) {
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
  const ws = i.workspaces[0];
  const src = ws ? (SOURCE_LABEL[ws.source] ?? ws.source) : '';
  const parent = issueById(board, i.parent_id);
  const tags = issueTags(board, i);
  const cat = categoryOf(i);
  return (
    <>
      <div className="row">
        <span>{t('Status')}</span>
        <span>
          {colLabel(i.column)}
          {i.archived ? t(' · archived') : ''}{' '}
          {i.state_source === 'hook' || i.state_source === 'agent' ? (
            <>
              <span
                className="tag"
                title={t(
                  'Reported by the conversation',
                )}
              >
                {STATE_SOURCE_LABEL[i.state_source]}
              </span>{' '}
            </>
          ) : i.state_guessed ? (
            <>
              <span className="tag guess">
                {src || t('Source')} {t('· status inferred')}
              </span>{' '}
            </>
          ) : null}
          <LinkAction
            onClick={(e) => pk.column(el(e), i)}
            trailingIcon="arrow_drop_down"
            title={t('Column')}
          >
            {i.column_source === 'manual' ? t('Manual') : t('Auto')}
          </LinkAction>
        </span>
      </div>
      <div className="row">
        <span>{t('Type')}</span>
        <span>
          <CategoryChip cat={cat.cat} onClick={(e) => pk.category(el(e), i)} />
          <BySource src={cat.src === 'default' ? null : cat.src} />
        </span>
      </div>
      <div className="row">
        <span>{t('Priority')}</span>
        <span>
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
          <LinkAction onClick={(e) => pk.tags(el(e), i)}>{t('+ Tag')}</LinkAction>
          <BySource src={i.tags_source} />
        </span>
      </div>
      <div className="row">
        <span>{t('Estimate')}</span>
        <span>
          <EstimateEdit issue={i} />
          {typeof i.estimate === 'number' ? null : (
            <span className="hint-inline">
              {' '}
              {t('Story points, summed per requirement')}
            </span>
          )}
        </span>
      </div>
      <div className="row">
        <span>{t('Requirement')}</span>
        <span>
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
          )}{' '}
          <LinkAction onClick={(e) => pk.project(el(e), i)} title={t('Change requirement')}>
            {t('Change')}
          </LinkAction>
          {aiFiled ? (
            <>
              {' '}
              <span className="tag ai" title={i.membership.evidence}>
                {t('Filed by AI')}
              </span>{' '}
              <LinkAction onClick={undoAi} title={t("Back to Unsorted; AI won't file it again")}>
                {t('Undo')}
              </LinkAction>
            </>
          ) : auto ? (
            <>
              {' '}
              <span className="tag">
                {t('Auto-filed ·')} {i.membership.evidence || t('rule')}
              </span>
            </>
          ) : null}
          {i.membership?.locked ? (
            <>
              {' '}
              <span className="tag lock">{t('Locked')}</span>
            </>
          ) : null}
        </span>
      </div>
      {i.claims?.length ? (
        <div className="row">
          <span>{t('Claim')}</span>
          <span>
            {i.claims.map((c) => (
              <div key={c.session} title={c.session}>
                <span className="tag">{t('Declared by the agent')}</span>{' '}
                {claimText(c, board?.now ?? c.updated_at ?? 0)}
              </div>
            ))}
          </span>
        </div>
      ) : null}
      <div className="row">
        <span>{t('Parent task')}</span>
        <span>
          {parent ? (
            <Link className="plain" href={issueHref(parent.id)}>
              {parent.key ? `${parent.key} ` : ''}
              <IssueTitle title={parent.title} />
            </Link>
          ) : (
            t('None')
          )}{' '}
          <LinkAction onClick={(e) => pk.parent(el(e), i)}>
            {parent ? t('Change') : t('Set')}
          </LinkAction>
        </span>
      </div>
      {i.last_step ? (
        <div className="row">
          <span>{t('Latest step')}</span>
          <span className="last-step">{i.last_step}</span>
        </div>
      ) : null}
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
 * Under each workspace: tabs (Overview + whatever the workspace UI registers), the run line, and the actions
 * (Stop / Message / Run log for hub runs, Move to… for every conversation).
 */
export function WorkspaceExtras({
  board,
  issue,
  w,
  overview,
  onMessage,
}: {
  board: Board | undefined;
  issue: Issue;
  w: Workspace;
  overview: ReactNode;
  onMessage: (w: Workspace) => void;
}) {
  const m3 = useSkin() === 'material3';
  const { fixture } = useShell();
  const act = useAction(fixture);
  const pk = useIssuePickers(board);
  const [tab, setTab] = useState('overview');
  const [log, setLog] = useState(false);
  const run = w.run;
  const tabs = workspaceTabs.filter((tv) => {
    try {
      return tv.when(w as unknown as Record<string, unknown>);
    } catch {
      return false;
    }
  });
  const active = tabs.find((tv) => tv.id === tab);
  const live = run && (run.state === 'running' || run.state === 'queued');
  const stop = () => run && act(() => stopRun(run.id), { ok: t('Stopped') });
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
      {tabs.length || run ? (
        <div className="wtabs" role="tablist" aria-label={t('this run')}>
          <button
            type="button"
            role="tab"
            aria-selected={!active}
            className={!active ? 'on' : undefined}
            onClick={() => setTab('overview')}
          >
            {t('Overview')}
          </button>
          {tabs.map((tv) => (
            <button
              key={tv.id}
              type="button"
              role="tab"
              aria-selected={active?.id === tv.id}
              className={active?.id === tv.id ? 'on' : undefined}
              onClick={() => setTab(tv.id)}
            >
              {tv.label}
            </button>
          ))}
        </div>
      ) : null}
      {active ? (
        <active.Component issueId={issue.id} workspaceId={w.id} />
      ) : (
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
            {tabs.some((tv) => tv.id === 'chat')
              ? btn(t('Chat on the board'), () => setTab('chat'))
              : null}
            {btn(t('Move to…'), (e) => pk.move(el(e), issue, w))}
          </div>
          {run && log ? <RunLog runId={run.id} /> : null}
        </>
      )}
    </>
  );
}
