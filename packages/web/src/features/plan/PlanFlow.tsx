'use client';

import type { Board, PlanTask } from '@shared/types';
import { useLayoutEffect, useRef, useState } from 'react';

import { CategoryChip } from '@/features/hierarchy/bits';
import { t } from '@/i18n';
import { agentProgress, issueById, taskId } from '@/lib/board';
import { Avatar } from '@/views/bits';

import { batches } from './plan';

const STATUS: Record<PlanTask['status'], () => string> = {
  waiting: () => t('Waiting'),
  queued: () => t('In line'),
  running: () => t('In progress'),
  merge: () => t('Yours to merge'),
  done: () => t('Done'),
  skipped: () => t('Skipped'),
  stopped: () => t('Stopped'),
  asks: () => t('Asks you'),
};

/** How a task of the plan is called: its ID once it is on the board, before that its number in the plan. */
export function planTaskId(board: Board, tasks: PlanTask[], x: PlanTask): string {
  const i = x.issue_id ? issueById(board, x.issue_id) : undefined;
  return (i && taskId(i)) || t('Task {n}', { n: tasks.indexOf(x) + 1 });
}

function what(board: Board, tasks: PlanTask[], x: PlanTask): string {
  const i = x.issue_id ? issueById(board, x.issue_id) : undefined;
  if (x.status === 'done') return x.pr?.state === 'MERGED' ? t('PR #{n} merged', { n: x.pr.number }) : t('Finished');
  if (x.status === 'merge' && x.pr)
    return x.pr.fail
      ? t('PR #{n}: checks failed', { n: x.pr.number })
      : x.pr.pending
        ? t('PR #{n}: checks running', { n: x.pr.number })
        : t('PR #{n} is ready', { n: x.pr.number });
  if (x.status === 'waiting') {
    const open = tasks.filter((d) => x.deps.includes(d.id) && d.status !== 'done' && d.status !== 'skipped');
    return open.length ? t('After {ids}', { ids: open.map((d) => planTaskId(board, tasks, d)).join(', ') }) : t('Next in line');
  }
  if (x.status === 'running') {
    const w = i?.workspaces.find((y) => y.id === x.wid);
    return w?.progress?.recent?.at(-1)?.step || i?.claims?.[0]?.text || t('Working');
  }
  return x.text;
}

type Line = { from: string; to: string; d: string; tip: string };

/** The plan as columns of tasks, left to right, with a line from each task to the ones that wait for it. */
export function PlanFlow({
  board,
  tasks,
  run,
  selected,
  onPick,
}: {
  board: Board;
  tasks: PlanTask[];
  run: boolean;
  selected: string | null;
  onPick: (x: PlanTask) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [lines, setLines] = useState<Line[]>([]);
  const cols = batches(tasks);
  const shape = tasks.map((x) => x.id + '<' + x.deps.join()).join(' ');
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const draw = () => {
      const o = el.getBoundingClientRect();
      const at = (id: string) => el.querySelector<HTMLElement>(`[data-plan-task="${id}"]`)?.getBoundingClientRect();
      const next: Line[] = [];
      for (const [to, deps] of shape.split(' ').map((s) => s.split('<') as [string, string]))
        for (const from of deps ? deps.split(',') : []) {
          const a = at(from);
          const b = at(to);
          if (!a || !b || b.left <= a.right) continue; // stacked on a narrow page: the card says what it waits for
          const [x1, y1, x2, y2] = [a.right - o.left, a.top + a.height / 2 - o.top, b.left - o.left - 5, b.top + b.height / 2 - o.top];
          const m = (x2 - x1) / 2;
          next.push({ from, to, d: `M${x1} ${y1}C${x1 + m} ${y1} ${x2 - m} ${y2} ${x2} ${y2}`, tip: `M${x2} ${y2 - 4}l5 4l-5 4z` });
        }
      setLines((old) => (JSON.stringify(old) === JSON.stringify(next) ? old : next));
    };
    draw();
    if (typeof ResizeObserver !== 'function') return;
    const ro = new ResizeObserver(draw);
    ro.observe(el);
    for (const c of el.querySelectorAll('[data-plan-task]')) ro.observe(c);
    return () => ro.disconnect();
  }, [shape]);
  return (
    <div className="pl-flow" ref={box} style={{ ['--pl-n' as string]: cols.length }}>
      <svg className="pl-lines" aria-hidden="true">
        {lines.map((l) => (
          <g key={l.from + l.to} className={!run && selected && (l.from === selected || l.to === selected) ? 'on' : undefined}>
            <path d={l.d} fill="none" />
            <path d={l.tip} className="tip" />
          </g>
        ))}
      </svg>
      {cols.map((c, n) => (
        <div className="pl-col" key={n}>
          <h3>
            {t('Batch {n}', { n: n + 1 })}{' '}
            <i>{c.length > 1 ? t('{n} can go side by side', { n: c.length }) : t('1 task')}</i>
          </h3>
          {c.map((x) => {
            const prof = board.capabilities?.profiles?.find((y) => y.name === x.profile);
            const i = x.issue_id ? issueById(board, x.issue_id) : undefined;
            const pct = x.status === 'running' && i ? agentProgress(i)?.pct : undefined;
            return (
              <button
                type="button"
                className="pl-task"
                key={x.id}
                data-plan-task={x.id}
                data-status={run ? x.status : undefined}
                aria-pressed={run ? undefined : selected === x.id}
                onClick={() => onPick(x)}
              >
                <span className="pl-top">
                  <CategoryChip cat={x.category} />
                  <span className="pl-mut">{planTaskId(board, tasks, x)}</span>
                  {run ? <b>{STATUS[x.status]()}</b> : null}
                </span>
                <span className="pl-title">{x.title}</span>
                <span className="pl-foot">
                  <Avatar model={prof?.label ?? x.profile} />
                  <span title={run ? what(board, tasks, x) : undefined}>{run ? what(board, tasks, x) : x.repo}</span>
                  {run ? null : <span className="pl-usd">${x.budget_usd}</span>}
                </span>
                {!run && x.deps.length ? (
                  <span className="pl-after">
                    {t('After {ids}', { ids: tasks.filter((d) => x.deps.includes(d.id)).map((d) => planTaskId(board, tasks, d)).join(', ') })}
                  </span>
                ) : null}
                {pct !== undefined ? (
                  <span className="pl-bar" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
                    <i style={{ width: `${pct}%` }} />
                  </span>
                ) : null}
              </button>
            );
          })}
        </div>
      ))}
    </div>
  );
}
