'use client';

import type { Board, Issue, Project } from '@shared/types';
import { useQuery } from '@tanstack/react-query';

import { EventRow } from '@/features/timeline/EventRow';
import { eventLine, foldRepeats, issuesById } from '@/features/timeline/rows';
import { getEvents } from '@/lib/api';

import { ActivityList } from './Activity';

const ROWS = 20;

/** A requirement's events in the timeline's rows (design U4): newest first, repeats of a task folded. Until the events
 *  answer, or when they cannot be read, what the board itself carries. */
export function ReqActivity({
  board,
  p,
  tasks,
  onOpen,
}: {
  board: Board;
  p: Project;
  tasks: Issue[];
  onOpen: (id: string) => void;
}) {
  const { data } = useQuery({
    queryKey: ['events', 'project', p.id],
    queryFn: ({ signal }) => getEvents({ project: p.id, limit: 200 }, undefined, signal),
    retry: false,
    refetchInterval: 30_000,
  });
  if (!data?.events.length) return <ActivityList board={board} list={tasks} onOpen={onOpen} limit={ROWS} />;
  const byId = issuesById(board);
  return (
    <div role="list">
      {foldRepeats(data.events)
        .slice(0, ROWS)
        .map((f) => {
          const i = byId.get(f.e.issue_id);
          return (
            <EventRow
              key={f.e.id}
              line={eventLine(f, i, board.now, { dated: true })}
              href={i ? `/?issue=${encodeURIComponent(i.id)}` : undefined}
              onOpen={onOpen}
            />
          );
        })}
    </div>
  );
}
