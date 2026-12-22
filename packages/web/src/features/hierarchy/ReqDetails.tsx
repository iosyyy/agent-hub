'use client';

import type { Board, Issue, Project } from '@shared/types';
import Link from 'next/link';
import { type MouseEvent, useState } from 'react';

import { useShell } from '@/components/shell-context';
import { t } from '@/i18n';
import { patchProject } from '@/lib/api';
import { PRIORITIES } from '@/lib/board';
import {
  CATEGORIES,
  categoryOf,
  catLabel,
  catLong,
  isOverdue,
  planDay,
  plannedFinish,
  themeColor,
} from '@/lib/hierarchy';
import { useAction } from '@/lib/mutations';
import { PrioChip } from '@/views/bits';

import { CategoryChip } from './bits';
import { PlannedDate } from './PlannedDate';
import { dateWrite, pinWrite } from './req-writes';

const STATUS_LABEL: Record<string, string> = {
  get todo() {
    return t('To do');
  },
  get running() {
    return t('In progress');
  },
  get done() {
    return t('Complete');
  },
};
const el = (e: MouseEvent<HTMLElement>) => e.currentTarget as HTMLElement;

/** The requirement's details: status, theme, project, priority, planned finish, pinned. */
export function ReqDetails({
  board,
  p,
  tasks: rows,
}: {
  board: Board;
  p: Project;
  tasks: Issue[];
}) {
  const { pick, fixture } = useShell();
  const act = useAction(fixture);
  const space = (board.spaces ?? []).find((x) => x.key === p.space);
  const themes = [
    ...new Set((board.projects ?? []).map((x) => x.theme).filter((tv): tv is string => !!tv)),
  ].sort((a, z) => a.localeCompare(z, 'zh'));
  const status = p.status ?? 'todo';
  const setStatus = (anchor: HTMLElement) =>
    pick({
      anchor,
      title: t('Requirement status'),
      search: false,
      groups: [
        {
          items: [
            {
              value: 'auto',
              label: t('Auto (from subtasks)'),
              sub: p.status_manual ? '' : t('current'),
            },
            ...(['todo', 'running', 'done'] as const).map((x) => ({
              value: x,
              label: STATUS_LABEL[x]!,
              sub: p.status_manual === x ? t('current') : '',
            })),
          ],
        },
      ],
      onPick: (v) =>
        void act(
          () =>
            patchProject(p.id, {
              status: v === 'auto' ? null : (v as 'todo' | 'running' | 'done'),
            }),
          { ok: t('Status changed') },
        ),
    });
  const setTheme = (anchor: HTMLElement) =>
    pick({
      anchor,
      title: t('Theme'),
      placeholder: t('Filter or type a new theme'),
      note: t('Locked'),
      groups: [
        {
          items: themes.map((tv) => ({
            value: `t:${tv}`,
            label: tv,
            icon: <i className="swc" style={{ background: themeColor(tv) }} />,
            sub: tv === p.theme ? t('current') : '',
          })),
        },
        { items: p.theme ? [{ value: 'none', label: t('No theme') }] : [] },
      ],
      extra: (q) =>
        q && !themes.some((tv) => tv === q.trim())
          ? [{ value: `t:${q.trim()}`, label: t('+ New theme "{v0}"', { v0: q.trim() }) }]
          : [],
      onPick: (v) =>
        void act(() => patchProject(p.id, { theme: v === 'none' ? null : v.slice(2) }), {
          ok: t('Theme changed'),
        }),
    });
  // A requirement with no priority of its own shows its highest task priority (agents set those), like Jira's
  // roll-up; the user's own choice always shows as is.
  const childPrio =
    PRIORITIES.map(([id]) => id).find((id) => rows.some((i) => i.priority === id)) ?? null;
  const setPrio = (anchor: HTMLElement) =>
    pick({
      anchor,
      title: t('Priority'),
      search: false,
      groups: [
        {
          items: [
            ...PRIORITIES.map(([id]) => ({
              value: id,
              label: '',
              icon: <PrioChip p={id} />,
              sub: p.priority === id ? t('current') : '',
            })),
            { value: 'none', label: t('Not set') },
          ],
        },
      ],
      onPick: (v) =>
        void act(
          () =>
            patchProject(p.id, {
              priority: v === 'none' ? null : (v as 'urgent' | 'high' | 'medium' | 'low'),
            }),
          { ok: t('Priority changed') },
        ),
    });
  return (
    <aside className="rside" aria-label={t('Requirement details')}>
      <h2>{t('Details')}</h2>
      <div className="rqp-flds">
        <div className="h1fld">
          <span>{t('Status')}</span>
          <span className="h1v">
            <button
              type="button"
              className="h1st"
              data-st={status}
              onClick={(e) => setStatus(el(e))}
              aria-haspopup="dialog"
              title={p.status_manual ? t('Status: locked') : t('From subtasks')}
            >
              {STATUS_LABEL[status]} ▾
            </button>
          </span>
        </div>
        <div className="h1fld">
          <span>{t('Theme')}</span>
          <span className="h1v">
            <button
              type="button"
              className={p.theme ? 'h1thchip' : 'h1thchip h1none'}
              onClick={(e) => setTheme(el(e))}
              aria-haspopup="dialog"
            >
              {p.theme || t('Set theme')}
            </button>
          </span>
        </div>
        <div className="h1fld">
          <span>{t('Project')}</span>
          <span className="h1v">
            {space ? (
              <Link href={`/?space=${encodeURIComponent(space.key)}`} title={space.key}>
                {space.name}
              </Link>
            ) : (
              t('Other')
            )}
          </span>
        </div>
        <div className="h1fld">
          <span>{t('Priority')}</span>
          <span className="h1v">
            <PrioChip p={p.priority ?? childPrio} onClick={(e) => setPrio(el(e))} />
            {!p.priority && childPrio ? (
              <span className="h1hint" title={t('Highest of its subtasks')}>
                {t('from subtasks')}
              </span>
            ) : null}
          </span>
        </div>
        <PlannedFinish board={board} p={p} tasks={rows} />
        <div className="h1fld">
          <span>{t('Pinned')}</span>
          <span className="h1v">
            {p.pinned ? t('Yes') : t('No')}{' '}
            <button type="button" className="rqp-act" onClick={() => void act(...pinWrite(p))}>
              {p.pinned ? t('Unpin') : t('Pin')}
            </button>
          </span>
        </div>
      </div>
    </aside>
  );
}

/** The latest of the types' dates; Change lists every type with its own date (a type without tasks can have one). */
function PlannedFinish({ board, p, tasks }: { board: Board; p: Project; tasks: Issue[] }) {
  const { pick, fixture } = useShell();
  const act = useAction(fixture);
  const [open, setOpen] = useState(false);
  const [added, setAdded] = useState<string[]>([]);
  const eta = p.eta ?? {};
  const now = board.now * 1000;
  const cats = CATEGORIES.map(([c]) => c).filter(
    (c) => eta[c] || added.includes(c) || tasks.some((i) => categoryOf(i).cat === c),
  );
  const late = new Set(
    cats.filter((c) => {
      const mine = tasks.filter((i) => categoryOf(i).cat === c);
      const done = mine.length > 0 && mine.every((i) => i.column === 'done'); // no task yet = nothing delivered
      return isOverdue(eta[c] ?? '', now) && !done;
    }),
  );
  const planned = cats.filter((c) => eta[c]);
  const last = plannedFinish(eta);
  const addType = (anchor: HTMLElement) =>
    pick({
      anchor,
      title: t('Type'),
      search: false,
      groups: [
        {
          items: CATEGORIES.filter(([c]) => !cats.includes(c)).map(([id, , long]) => ({
            value: id,
            label: long,
          })),
        },
      ],
      onPick: (v) => setAdded((xs) => [...xs, v]),
    });
  return (
    <div className="h1fld">
      <span>{t('Planned finish')}</span>
      <div className="h1v">
        <span title={planned.map((c) => `${catLong(c)} ${eta[c]}`).join(' · ')}>
          {last ? planDay(last, now) : '—'}
        </span>{' '}
        {late.size ? (
          <span className="h1ov">
            {/* the date shown is the latest one: with several types, say which of them is late */}
            {planned.length > 1 ? `${[...late].map(catLabel).join(t(', '))} ` : ''}
            {t('Overdue')}
          </span>
        ) : null}{' '}
        <button
          type="button"
          className="rqp-act"
          aria-expanded={open}
          onClick={() => setOpen((x) => !x)}
        >
          {open ? t('Collapse') : last ? t('Change') : t('Set')}
        </button>
        {open ? (
          <div className="rqp-etas">
            {cats.map((c) => (
              <span className={late.has(c) ? 'h1eta h1over' : 'h1eta'} key={c}>
                <CategoryChip
                  cat={c}
                  title={t('Planned finish date of {v0}', { v0: catLong(c) })}
                />
                <PlannedDate
                  value={eta[c] ?? ''}
                  label={t('{v0} planned finish date', { v0: catLong(c) })}
                  over={late.has(c)}
                  now={now}
                  onSave={(d) => void act(...dateWrite(p, c, d))}
                />
                {late.has(c) ? <span className="h1ov">{t('Overdue')}</span> : null}
              </span>
            ))}
            {cats.length < CATEGORIES.length ? (
              <button
                type="button"
                className="rqp-act"
                onClick={(e) => addType(el(e))}
                aria-haspopup="dialog"
              >
                {t('+ Type')}
              </button>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}
