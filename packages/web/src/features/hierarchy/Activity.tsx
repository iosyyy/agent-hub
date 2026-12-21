'use client';

import type { Board, Issue } from '@shared/types';

import { t } from '@/i18n';
import { ago, issueById, taskId } from '@/lib/board';
import { type Activity, activityOf } from '@/lib/hierarchy';

const KIND: Record<Activity['kind'], string> = {
  get state() {
    return t('Status');
  },
  pr: 'PR',
  claim: 'agent',
  get doc() {
    return t('Doc');
  },
  get event() {
    return t('Event');
  },
  get created() {
    return t('Created');
  },
};

/** Jira's Activity → History (design H1 extra 3): what the board already knows about these tasks, newest first. */
export function ActivityList({
  board,
  list,
  onOpen,
  limit = 20,
}: {
  board: Board | undefined;
  list: Issue[];
  onOpen?: (id: string) => void;
  limit?: number;
}) {
  const items = activityOf(board, list, limit);
  const now = board?.now ?? 0;
  if (!items.length) return <div className="h1none">{t('No activity yet')}</div>;
  return (
    <>
      {items.map((a, n) => {
        const i = issueById(board, a.issueId);
        return (
          <div className="h1it h1act" key={`${a.ts}-${n}`} data-kind={a.kind}>
            <span className="h1w">{ago(a.ts, now)}</span>
            <span className="h1rel">{KIND[a.kind]}</span>
            {onOpen && i ? (
              <a
                href={`/?issue=${encodeURIComponent(i.id)}`}
                onClick={(e) => {
                  if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
                  e.preventDefault();
                  onOpen(i.id);
                }}
                title={t('Open {v0}', { v0: taskId(i) })}
              >
                {a.text}
              </a>
            ) : (
              <span>{a.text}</span>
            )}
            {a.count && a.count > 1 ? (
              <span
                className="h1n"
                title={t('{count} times in a row; the time is the latest', { count: a.count })}
              >
                × {a.count}
              </span>
            ) : null}
          </div>
        );
      })}
    </>
  );
}
