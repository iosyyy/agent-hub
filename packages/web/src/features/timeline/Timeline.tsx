'use client';

import './timeline.css';

import type { Board, Issue, TimelineEvent } from '@shared/types';
import { useEffect, useMemo, useState } from 'react';

import { ChoiceChips } from '@/components/ChoiceChips';
import { ActiveFilters, FilterBar } from '@/features/board/FilterBar';
import { t } from '@/i18n';
import { taskId } from '@/lib/board';
import { useEvents } from '@/lib/queries';
import { type EventsMode, issuePanelHref, useUrlState } from '@/lib/url-state';
import { titleText } from '@/views/bits';

import { EventRow } from './EventRow';
import {
  eventLine,
  type Folded,
  foldRepeats,
  fromBoardEvents,
  groupByDay,
  groupByTask,
  IMPORTANT,
  isImportant,
  issuesById,
  withId,
} from './rows';

/** Rows the page fills itself with before it waits for "Show earlier", and the pages it asks for at most to get there
 *  (a filter can leave little of a page). */
const FILL_ROWS = 30;
const FILL_PAGES = 5;
/** By task: a task's rows before "N more". */
const TASK_ROWS = 5;

const MODES = (): { id: EventsMode; label: string }[] => [
  { id: '', label: t('Important') },
  { id: 'all', label: t('All') },
  { id: 'task', label: t('By task') },
];

/** The board's Timeline tab (design U1): the important events of the shown tasks, all of them, or grouped by task. */
export function BoardTimeline({ board, list, fixture = false }: { board: Board; list: Issue[]; fixture?: boolean }) {
  const mode = useUrlState((s) => s.events);
  const setMode = useUrlState((s) => s.setEvents);
  const space = useUrlState((s) => s.space);
  const q = useEvents({ kinds: mode ? undefined : IMPORTANT, space }, !fixture);
  // no events route (the sample board, an older hub): the board's own newest events
  const local = fixture || (q.isError && !q.data);
  const shown = useMemo(() => new Set(list.map((i) => i.id)), [list]);
  const byId = useMemo(() => issuesById(board), [board]);
  const events = useMemo(() => {
    const all: TimelineEvent[] = local
      ? fromBoardEvents(board.events).filter((e) => mode || isImportant(e.kind))
      : (q.data?.pages ?? []).flatMap((p) => p.events);
    return all.filter((e) => shown.has(e.issue_id));
  }, [local, board.events, mode, q.data, shown]);
  const pages = q.data?.pages.length ?? 0;
  const { hasNextPage, isFetching, isFetchingNextPage, fetchNextPage } = q;
  useEffect(() => {
    if (!local && hasNextPage && !isFetching && events.length < FILL_ROWS && pages < FILL_PAGES) void fetchNextPage();
  }, [local, hasNextPage, isFetching, fetchNextPage, events.length, pages]);

  const keep = useUrlState((s) => s.skin);
  const openIssue = useUrlState((s) => s.openIssue);
  const href = (id: string) => issuePanelHref(id, { skin: keep, fixture });
  const row = (f: Folded, opts?: { bare: boolean; dated: boolean }) => (
    <EventRow
      key={f.e.id}
      line={eventLine(f, byId.get(f.e.issue_id), board.now, opts)}
      href={href(f.e.issue_id)}
      onOpen={openIssue}
    />
  );
  return (
    <>
      <div className="tmhead">
        <ChoiceChips
          label={t('Timeline view')}
          items={MODES()}
          value={mode}
          onChange={(id) => setMode(id as EventsMode)}
        />
        <FilterBar issues={board.issues} board={board} />
      </div>
      <ActiveFilters board={board} />
      <div className={mode === 'task' ? 'tmbox bytask' : 'tmbox'}>
        {mode === 'task'
          ? groupByTask(events).map((g) => {
              const i = byId.get(g.issueId);
              const name = withId(i ? taskId(i) : '', titleText(i?.title));
              return (
                <section key={g.issueId} aria-label={name} data-task={g.issueId}>
                  <h2 className="tmday tmtask">
                    <a
                      className="tms"
                      href={href(g.issueId)}
                      title={name}
                      onClick={(e) => {
                        if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
                        e.preventDefault();
                        openIssue(g.issueId);
                      }}
                    >
                      {name}
                    </a>
                  </h2>
                  <TaskRows rows={foldRepeats(g.items)} render={(f) => row(f, { bare: true, dated: true })} />
                </section>
              );
            })
          : groupByDay(events, board.now).map((g) => (
              <section key={g.day} aria-label={g.day} data-day={g.day}>
                <h2 className="tmday">{g.day}</h2>
                <div role="list">{foldRepeats(g.items).map((f) => row(f))}</div>
              </section>
            ))}
        {!events.length ? (
          <div className="tmnote">{!local && (q.isPending || isFetchingNextPage) ? t('Loading…') : t('No events yet')}</div>
        ) : null}
        {!local && hasNextPage ? (
          <button type="button" className="tmmore" disabled={isFetchingNextPage} onClick={() => void fetchNextPage()}>
            {isFetchingNextPage ? t('Loading…') : t('Show earlier')}
          </button>
        ) : null}
      </div>
    </>
  );
}

function TaskRows({ rows, render }: { rows: Folded[]; render: (f: Folded) => React.ReactNode }) {
  const [all, setAll] = useState(false);
  const rest = rows.length - TASK_ROWS;
  return (
    <>
      <div role="list">{(all ? rows : rows.slice(0, TASK_ROWS)).map(render)}</div>
      {rest > 0 ? (
        <button type="button" className="tmmore" aria-expanded={all} onClick={() => setAll((x) => !x)}>
          {all ? t('Show less') : t('{n} more', { n: rest })}
        </button>
      ) : null}
    </>
  );
}
