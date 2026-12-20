'use client';

import type { Board, Issue } from '@shared/types';

import { ago, issueById, taskId } from '@/lib/board';
import { type Activity, activityOf } from '@/lib/hierarchy';

const KIND: Record<Activity['kind'], string> = { state: '状态', pr: 'PR', claim: 'agent', doc: '文档', event: '事件', created: '新建' };

/** Jira's Activity → History (design H1 extra 3): what the board already knows about these tasks, newest first. */
export function ActivityList({ board, list, onOpen, limit = 20 }: { board: Board | undefined; list: Issue[]; onOpen?: (id: string) => void; limit?: number }) {
  const items = activityOf(board, list, limit);
  const now = board?.now ?? 0;
  if (!items.length) return <div className="h1none">还没有活动</div>;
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
                title={`打开 ${taskId(i)}`}
              >
                {a.text}
              </a>
            ) : (
              <span>{a.text}</span>
            )}
            {a.count && a.count > 1 ? <span className="h1n" title={`连续 ${a.count} 次，时间是最近一次`}>× {a.count}</span> : null}
          </div>
        );
      })}
    </>
  );
}
