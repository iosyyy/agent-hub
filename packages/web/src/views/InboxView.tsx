'use client';

import '@/features/inbox/inbox.css';

import { Button, Tabs, useSkin } from '@agent-hub/ui';
import type { Board, Issue } from '@shared/types';
import Link from 'next/link';
import { type ChangeEvent, type MouseEvent, useState } from 'react';

import { useShell } from '@/components/shell-context';
import { useIssuePickers } from '@/features/issues/pickers';
import { t, tn } from '@/i18n';
import { createProject, inboxAccept, inboxClassify, patchIssue, undoAutofile } from '@/lib/api';
import { ago, issueById, projectById, projectName, withIssue } from '@/lib/board';
import {
  type Dest,
  groupRows,
  type InboxGroup,
  type InboxRow,
  inboxRows,
  type InboxTab,
  issueAgent,
  rowTasks,
  toggleSelection,
} from '@/lib/inbox';
import { useAction } from '@/lib/mutations';
import { useBoard } from '@/lib/queries';
import { useUrlState } from '@/lib/url-state';

import { FixtureTag, IssueTitle, titleText } from './bits';
import { IssuePanel } from './IssuePanel';

const el = (e: MouseEvent<HTMLElement>) => e.currentTarget as HTMLElement;

/** What a group is called: where its tasks go. */
function groupLabel(d: Dest): string {
  if (d.kind === 'project') return t('Add to "{name}"', { name: projectName(d.project) });
  if (d.kind === 'new') return t('New requirement "{name}"', { name: d.title });
  return d.oneoff ? t('Archive · Codex one-off runs') : t('Archive suggested');
}

/** The same destination on a row's chip. */
function chipLabel(d: Dest): string {
  if (d.kind === 'project') return projectName(d.project);
  if (d.kind === 'new') return t('New: {name}', { name: d.title });
  return t('Archive');
}

/** A row's title: the folded one-off card says how many runs it stands for. */
function rowTitle(i: Issue): string {
  const n = i.collapsed?.count;
  return n ? tn(n, '{n} one-off Codex run', '{n} one-off Codex runs') : titleText(i.title);
}

/** agent · repo · age (the folded card: why it is suggested instead). */
function rowMeta(r: InboxRow, now: number): string {
  const i = r.issue;
  if (i.collapsed && r.sg?.evidence) return r.sg.evidence;
  return [issueAgent(i), i.repo || t('no repo'), ago(i.last_at, now)].filter(Boolean).join(' · ');
}

/** Applies each row's own suggestion, one write after another; a new requirement is made once per name. */
async function applySuggestions(rows: InboxRow[]) {
  const made = new Map<string, string>();
  for (const r of rows) {
    const d = r.dest;
    if (!d) continue;
    if (d.kind === 'archive') {
      await patchIssue(r.issue.id, { archived: true });
      continue;
    }
    let pid = d.kind === 'project' ? d.project.id : made.get(d.title.toLowerCase());
    if (!pid && d.kind === 'new') {
      pid = (await createProject({ title: d.title })).project_id;
      made.set(d.title.toLowerCase(), pid);
    }
    if (pid) await inboxAccept({ issue_id: r.issue.id, project_id: pid });
  }
}

const patchAll = (b: Board, ids: string[], patch: Parameters<typeof withIssue>[2]) =>
  ids.reduce((x, id) => withIssue(x, id, patch), b);

/**
 * /inbox — Unsorted (design R2, 2026-12-22): tasks with a suggestion grouped by where they would go (one Confirm per
 * row, Confirm all per group), tasks without one, and tasks the hub filed itself (Undo). Rows can be ticked for the
 * bulk bar; shift extends the selection.
 */
export function InboxView() {
  const { data } = useBoard();
  const board = data?.board;
  const m3 = useSkin() === 'material3';
  const s = useUrlState();
  const { openProject, pick, fixture } = useShell();
  const act = useAction(fixture);
  const pk = useIssuePickers(board);
  const { sug, none, filed } = inboxRows(board, s.space);
  const [picked, setPicked] = useState<InboxTab | null>(null);
  const tab: InboxTab = picked ?? (sug.length || !none.length ? 'sug' : 'none');
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [anchor, setAnchor] = useState<string | null>(null);
  const groups = groupRows(sug);
  const rows: InboxRow[] =
    tab === 'sug' ? groups.flatMap((g) => g.rows) : tab === 'none' ? none : [];
  const order = rows.map((r) => r.issue.id);
  const chosen = rows.filter((r) => selected.has(r.issue.id));
  const sel = issueById(board, s.issue);
  const now = board?.now ?? 0;
  const ai = board?.inbox_ai;
  const running = ai?.state === 'running';
  const aiLine = !ai
    ? ''
    : running
      ? t('Sorting {v0} tasks…', { v0: ai.count ?? '' })
      : ai.state === 'failed'
        ? t('Last AI sort failed ({v0}): {v1}', {
            v0: ago(ai.finished_at || ai.at, now),
            v1: ai.error || t('no result'),
          })
        : t('Last AI sort {v0} · ${v1}', {
            v0: ago(ai.finished_at || ai.at, now),
            v1: (ai.cost ?? 0).toFixed(2),
          });
  const clear = () => {
    setSelected(new Set());
    setAnchor(null);
  };
  const setTab = (id: string) => {
    setPicked(id as InboxTab);
    clear();
  };
  const tick = (id: string, e: ChangeEvent<HTMLInputElement>) => {
    const shift = (e.nativeEvent as globalThis.MouseEvent).shiftKey;
    setSelected((cur) => toggleSelection(order, cur, id, { shift, anchor }));
    setAnchor(id);
  };
  const tickAll = (ids: string[], on: boolean) =>
    setSelected((cur) => {
      const next = new Set(cur);
      ids.forEach((id) => (on ? next.add(id) : next.delete(id)));
      return next;
    });

  const confirm = (list: InboxRow[]) => {
    const withDest = list.filter((r) => r.dest);
    if (!withDest.length) return;
    const one = withDest.length === 1 ? withDest[0]! : null;
    const d = one?.dest;
    void act(() => applySuggestions(withDest), {
      ok: !d
        ? t('Confirmed {n} suggestions', { n: withDest.length })
        : d.kind === 'archive'
          ? t('Archived')
          : d.kind === 'project'
            ? t('Filed under {v0}', { v0: projectName(d.project) })
            : t('Moved to the new requirement'),
      optimistic: (b) =>
        withDest.reduce(
          (x, r) =>
            r.dest!.kind === 'archive'
              ? withIssue(x, r.issue.id, { archived: true })
              : r.dest!.kind === 'project'
                ? withIssue(x, r.issue.id, { project_id: r.dest!.project.id })
                : x,
          b,
        ),
    });
    clear();
  };
  const archive = (list: InboxRow[]) => {
    const ids = list.map((r) => r.issue.id);
    if (!ids.length) return;
    void act(
      async () => {
        for (const id of ids) await patchIssue(id, { archived: true });
      },
      {
        ok: ids.length === 1 ? t('Archived') : t('Archived {n} tasks', { n: ids.length }),
        optimistic: (b) => patchAll(b, ids, { archived: true }),
      },
    );
    clear();
  };
  const moveMany = (a: HTMLElement, list: InboxRow[]) => {
    const ids = list.map((r) => r.issue.id);
    pick({
      anchor: a,
      title: t('Move to a requirement'),
      groups: [
        {
          label: t('Requirements'),
          items: (board?.projects ?? [])
            .filter((p) => !p.archived)
            .map((p) => ({
              value: p.id,
              label: projectName(p),
              icon: <i className="swc" style={{ background: p.color || '#738496' }} />,
              keywords: p.key,
            })),
        },
      ],
      onPick: (pid) => {
        void act(
          async () => {
            for (const id of ids) await inboxAccept({ issue_id: id, project_id: pid });
          },
          {
            ok: t('Moved {n} tasks', { n: ids.length }),
            optimistic: (b) => patchAll(b, ids, { project_id: pid }),
          },
        );
        clear();
      },
    });
  };
  const more = (a: HTMLElement, r: InboxRow) =>
    pick({
      anchor: a,
      title: t('More actions'),
      search: false,
      groups: [
        {
          items: [
            ...(r.dest ? [{ value: 'other', label: t('Pick another requirement') }] : []),
            { value: 'new', label: t('New requirement') },
            { value: 'archive', label: t('Archive') },
          ],
        },
      ],
      onPick: (v) => {
        if (v === 'other') pk.project(a, r.issue);
        if (v === 'archive') archive([r]);
        if (v === 'new')
          openProject(
            (pid) =>
              void act(() => patchIssue(r.issue.id, { project_id: pid }), {
                ok: t('Moved to the new requirement'),
              }),
          );
      },
    });

  const row = (r: InboxRow) => {
    const i = r.issue;
    const on = selected.has(i.id);
    const title = rowTitle(i);
    return (
      <div className={on ? 'ibx-r sel' : 'ibx-r'} key={i.id} data-inbox-row={i.id}>
        <input
          type="checkbox"
          className="ibx-ck"
          checked={on}
          aria-label={t('Select {title}', { title })}
          onChange={(e) => tick(i.id, e)}
        />
        <div className="ibx-m">
          <Link className="plain ibx-t" href={`/inbox?issue=${encodeURIComponent(i.id)}`}>
            {i.collapsed ? title : <IssueTitle title={i.title} />}
          </Link>
          <div className="ibx-s">{rowMeta(r, now)}</div>
        </div>
        <div className="ibx-d">
          {r.dest ? (
            <>
              <span className="ibx-chip" title={r.sg?.evidence || undefined}>
                <span aria-hidden="true">→ </span>
                {chipLabel(r.dest)}
              </span>
              {r.sg?.confidence === 'high' ? (
                <span className="ibx-c">{t('High confidence')}</span>
              ) : null}
            </>
          ) : null}
        </div>
        <div className="ibx-a">
          {r.dest ? (
            <Button icon="check" onClick={() => confirm([r])}>
              {m3 ? t('Confirm') : `✓ ${t('Confirm')}`}
            </Button>
          ) : (
            <Button onClick={(e: MouseEvent<HTMLElement>) => pk.project(el(e), i)}>
              {t('Move to requirement…')}
            </Button>
          )}
          <button
            type="button"
            className="ibx-more"
            aria-label={t('More actions')}
            title={t('More actions')}
            aria-haspopup="dialog"
            onClick={(e) => more(el(e), r)}
          >
            ⋯
          </button>
        </div>
      </div>
    );
  };
  const head = (label: string, list: InboxRow[], tasks: number, action?: () => void) => {
    const ids = list.map((r) => r.issue.id);
    const n = ids.filter((id) => selected.has(id)).length;
    return (
      <div className="ibx-gh">
        <input
          type="checkbox"
          className="ibx-ck"
          checked={n > 0 && n === ids.length}
          ref={(node) => {
            if (node) node.indeterminate = n > 0 && n < ids.length;
          }}
          aria-label={t('Select all in "{label}"', { label })}
          onChange={() => tickAll(ids, n !== ids.length)}
        />
        <b>{label}</b>
        <span className="ibx-gn">{tn(tasks, '{n} task', '{n} tasks')}</span>
        <span className="grow" />
        {action ? <Button onClick={action}>{t('Confirm all')}</Button> : null}
      </div>
    );
  };
  const group = (g: InboxGroup) => {
    const label = groupLabel(g.dest);
    return (
      <section className="ibx-g" key={g.key} aria-label={label} data-inbox-group={g.key}>
        {head(label, g.rows, g.tasks, () => confirm(g.rows))}
        {g.rows.map(row)}
      </section>
    );
  };
  const filedRow = (i: Issue) => {
    const p = projectById(board, i.project_id);
    return (
      <div className="ibx-r nock" key={i.id} data-inbox-row={i.id}>
        <div className="ibx-m">
          <Link className="plain ibx-t" href={`/inbox?issue=${encodeURIComponent(i.id)}`}>
            <IssueTitle title={i.title} />
          </Link>
          <div className="ibx-s">
            {[issueAgent(i), i.repo || t('no repo'), ago(i.membership.filed_at ?? i.last_at, now)]
              .filter(Boolean)
              .join(' · ')}
          </div>
        </div>
        <div className="ibx-d">
          <span className="ibx-chip" title={i.membership.evidence || undefined}>
            <span aria-hidden="true">→ </span>
            {projectName(p)}
          </span>
        </div>
        <div className="ibx-a">
          <Button
            title={t("Back to Unsorted; AI won't file it again")}
            onClick={() =>
              act(() => undoAutofile(i.id), {
                ok: t('Moved back to Unsorted'),
                optimistic: (b) =>
                  withIssue(b, i.id, {
                    project_id: null,
                    membership: { source: 'inbox', evidence: '', locked: false },
                  }),
              })
            }
          >
            {t('Undo')}
          </Button>
        </div>
      </div>
    );
  };
  const empty = (title: string, text?: string) => (
    <div className="empty">
      <h3>{title}</h3>
      {text}
    </div>
  );
  const canConfirm = chosen.some((r) => r.dest);
  return (
    <>
      <div className="head ibx-head">
        <div className="title">
          <h1 title={t('Tasks with no ticket or parent land here. Confirmed moves are locked')}>
            {t('Unsorted')}
            <span className="ibx-n" data-inbox-count>
              {sug.length + none.length}
            </span>
          </h1>
          <FixtureTag on={!!data?.fixture} />
          <span className="grow" />
          {aiLine ? (
            <span className="ibx-ai" data-inbox-ai={ai?.state}>
              {aiLine}
            </span>
          ) : null}
          <Button
            variant="primary"
            icon="auto_awesome"
            disabled={running || !(sug.length + none.length)}
            title={t(
              'AI sees titles, repos and branches, not conversations. Nothing applies until you confirm',
            )}
            onClick={() => act(() => inboxClassify(), { ok: (r) => r.message })}
          >
            {running ? t('Sorting…') : m3 ? t('Sort with AI') : `✦ ${t('Sort with AI')}`}
          </Button>
        </div>
        <Tabs
          label={t('Unsorted')}
          active={tab}
          onChange={setTab}
          items={[
            { id: 'sug', label: t('With suggestion {n}', { n: sug.length }) },
            { id: 'none', label: t('No suggestion {n}', { n: none.length }) },
            { id: 'filed', label: t('Filed by AI {n}', { n: filed.length }) },
          ]}
        />
      </div>
      <div className="body">
        <div className="inbox ibx" data-inbox-tab={tab}>
          {chosen.length ? (
            <div className="ibx-bulk" role="toolbar" aria-label={t('Selected tasks')}>
              <span className="ibx-bn" aria-live="polite">
                {t('{n} selected', { n: chosen.length })}
              </span>
              <span className="grow" />
              <Button disabled={!canConfirm} onClick={() => confirm(chosen)}>
                {t('Confirm suggestions')}
              </Button>
              <Button onClick={(e: MouseEvent<HTMLElement>) => moveMany(el(e), chosen)}>
                {t('Move to requirement…')}
              </Button>
              <Button onClick={() => archive(chosen)}>{t('Archive')}</Button>
            </div>
          ) : null}
          {tab === 'sug' ? (
            groups.length ? (
              groups.map(group)
            ) : none.length ? (
              empty(t('No suggestions yet'), t('Sort with AI to get some'))
            ) : (
              empty(t('No unsorted tasks'), t('Every task has a requirement'))
            )
          ) : tab === 'none' ? (
            none.length ? (
              <section className="ibx-g" aria-label={t('No suggestion')}>
                {head(
                  t('No suggestion'),
                  none,
                  none.reduce((n, r) => n + rowTasks(r), 0),
                )}
                {none.map(row)}
              </section>
            ) : (
              empty(t('Every unsorted task has a suggestion'))
            )
          ) : filed.length ? (
            <section className="ibx-g" aria-label={t('Filed by AI')}>
              {filed.map(filedRow)}
            </section>
          ) : (
            empty(t('Nothing filed by AI'))
          )}
        </div>
        {sel ? <IssuePanel board={board} issue={sel} onClose={s.closeIssue} /> : null}
      </div>
    </>
  );
}
