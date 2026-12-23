import type { Plan, PlanTask } from '@shared/types';

type Deps = Pick<PlanTask, 'id' | 'deps'>;

/** Every task `id` waits for, directly or not. */
export function before(tasks: Deps[], id: string): Set<string> {
  const by = new Map(tasks.map((x) => [x.id, x.deps]));
  const seen = new Set<string>();
  const todo = [id];
  while (todo.length)
    for (const d of by.get(todo.pop()!) ?? [])
      if (by.has(d) && !seen.has(d)) {
        seen.add(d);
        todo.push(d);
      }
  return seen;
}

/** The tasks in batches: a task is one batch after the last one it waits for. */
export function batches<T extends Deps>(tasks: T[]): T[][] {
  const by = new Map(tasks.map((x) => [x.id, x]));
  const level = new Map<string, number>();
  const of = (id: string): number => {
    const known = level.get(id);
    if (known !== undefined) return known;
    level.set(id, 0); // a circle (refused by the server) ends here instead of never
    const deps = by.get(id)!.deps.filter((d) => by.has(d));
    const n = deps.length ? 1 + Math.max(...deps.map(of)) : 0;
    level.set(id, n);
    return n;
  };
  const out: T[][] = [];
  for (const x of tasks) (out[of(x.id)] ??= []).push(x);
  return out.filter(Boolean);
}

/** What `id` may still be made to wait for: anything that does not wait for it already. */
export const mayWaitFor = <T extends Deps>(tasks: T[], id: string): T[] =>
  tasks.filter((x) => x.id !== id && !before(tasks, x.id).has(id));

export const settled = (x: PlanTask) => x.status === 'done' || x.status === 'skipped';
export const stuck = (x: PlanTask) => x.status === 'stopped' || x.status === 'asks';
export const underWay = (p: Plan | null | undefined) => p?.state === 'running' || p?.state === 'paused';
/** The plan takes the place of the subtask table: being made, waiting for the user's yes, or under way. */
export const onPage = (p: Plan | null | undefined) =>
  !!p && (p.state === 'splitting' || p.state === 'failed' || p.state === 'ready' || underWay(p));

/** The tasks that cannot start because `id` stopped. */
export const heldBack = (tasks: PlanTask[], id: string) =>
  tasks.filter((x) => (x.status === 'waiting' || x.status === 'queued') && before(tasks, x.id).has(id));

/** The first pull request that waits for the user, a task behind it, and what that one still waits for besides. */
export function afterMerge(tasks: PlanTask[]): { merge: PlanTask; next: PlanTask; rest: PlanTask[] } | null {
  const by = new Map(tasks.map((x) => [x.id, x]));
  for (const merge of tasks.filter((x) => x.status === 'merge' && x.pr))
    for (const next of tasks.filter((x) => x.status === 'waiting' && x.deps.includes(merge.id)))
      return { merge, next, rest: next.deps.filter((d) => d !== merge.id).map((d) => by.get(d)!).filter((x) => x && !settled(x)) };
  return null;
}

export const newTaskId = (tasks: Deps[]) =>
  `t${Math.max(0, ...tasks.map((x) => Number(x.id.replace(/\D/g, '')) || 0)) + 1}`;
