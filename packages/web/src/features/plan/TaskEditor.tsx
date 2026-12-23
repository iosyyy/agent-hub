'use client';

import { Button, IconButton, Select, TextArea, TextField } from '@agent-hub/ui';
import type { Category, PlanTask } from '@shared/types';
import type { Board } from '@shared/types';

import { t } from '@/i18n';
import { CATEGORIES } from '@/lib/hierarchy';

import { mayWaitFor } from './plan';
import { planTaskId } from './PlanFlow';

/** One task of a plan that was not started: everything about it can be changed. */
export function TaskEditor({
  board,
  tasks,
  task,
  onChange,
  onDelete,
  onClose,
}: {
  board: Board;
  tasks: PlanTask[];
  task: PlanTask;
  onChange: (next: PlanTask) => void;
  onDelete: () => void;
  onClose: () => void;
}) {
  const set = (f: Partial<PlanTask>) => onChange({ ...task, ...f });
  const others = mayWaitFor(tasks, task.id);
  const caps = board.capabilities;
  return (
    <aside className="pl-edit" aria-label={planTaskId(board, tasks, task)}>
      <h3>
        {planTaskId(board, tasks, task)}
        <IconButton icon="close" label={t('Close')} onClick={onClose} />
      </h3>
      <TextArea label={t('Title')} value={task.title} onChange={(title) => set({ title: title.replace(/\n/g, ' ') })} rows={2} />
      <TextArea label={t('What to do')} value={task.body} onChange={(body) => set({ body })} rows={5} />
      <TextArea label={t('Done when')} value={task.accept} onChange={(accept) => set({ accept })} rows={3} />
      <div className="pl-two">
        <Select
          className="full"
          label={t('Agent')}
          value={task.profile}
          onChange={(profile) => set({ profile })}
          options={(caps?.profiles ?? []).map((x) => ({ value: x.name, label: x.label }))}
        />
        <Select
          className="full"
          label={t('Repo')}
          value={task.repo}
          onChange={(repo) => set({ repo })}
          options={(caps?.repos ?? []).filter((r) => r.path).map((r) => ({ value: r.short, label: r.short }))}
        />
        <Select
          label={t('Type')}
          value={task.category}
          onChange={(v) => set({ category: v as Category })}
          options={CATEGORIES.map(([id, label]) => ({ value: id, label }))}
        />
        <TextField
          label={t('Budget cap ($)')}
          type="number"
          value={String(task.budget_usd || '')}
          onChange={(v) => set({ budget_usd: Number(v) || 0 })}
        />
      </div>
      <fieldset className="pl-deps">
        <legend>{t('Starts after')}</legend>
        {others.map((x) => (
          <label key={x.id}>
            <input
              type="checkbox"
              checked={task.deps.includes(x.id)}
              onChange={(e) => set({ deps: e.target.checked ? [...task.deps, x.id] : task.deps.filter((d) => d !== x.id) })}
            />
            <span>
              {planTaskId(board, tasks, x)} {x.title}
            </span>
          </label>
        ))}
        {others.length ? null : <span className="pl-mut">{t('Nothing it could wait for')}</span>}
      </fieldset>
      {tasks.length > 1 ? (
        <Button variant="danger" onClick={onDelete}>
          {t('Remove this task')}
        </Button>
      ) : null}
    </aside>
  );
}
