import type { PlanTask } from '@shared/types';
import { describe, expect, it } from 'vitest';

import { afterMerge, batches, before, heldBack, mayWaitFor, newTaskId } from './plan';

const task = (id: string, deps: string[] = [], more: Partial<PlanTask> = {}) =>
  ({ id, deps, status: 'waiting', pr: null, ...more }) as PlanTask;
const FIVE = [task('t1'), task('t2', ['t1']), task('t3', ['t1']), task('t4', ['t1']), task('t5', ['t2', 't3'])];

describe('plan', () => {
  it('puts a task one batch after the last one it waits for', () => {
    expect(batches(FIVE).map((b) => b.map((x) => x.id))).toEqual([['t1'], ['t2', 't3', 't4'], ['t5']]);
    expect(batches([task('a', ['b']), task('b', ['a'])]).flat()).toHaveLength(2);
  });
  it('knows what waits for what, also through others', () => {
    expect([...before(FIVE, 't5')].sort()).toEqual(['t1', 't2', 't3']);
    expect(mayWaitFor(FIVE, 't1')).toEqual([]);
    expect(mayWaitFor(FIVE, 't3').map((x) => x.id)).toEqual(['t1', 't2', 't4']);
  });
  it('says what a merge sets free and what a stop holds back', () => {
    const run = FIVE.map((x) =>
      x.id === 't1' ? { ...x, status: 'done' as const } : x.id === 't2' ? { ...x, status: 'running' as const }
        : x.id === 't3' ? { ...x, status: 'merge' as const, pr: { url: 'u', number: 43, state: 'OPEN', fail: 0, pending: 0 } } : x,
    );
    const m = afterMerge(run)!;
    expect([m.merge.id, m.next.id, m.rest.map((x) => x.id)]).toEqual(['t3', 't5', ['t2']]);
    expect(heldBack(run, 't2').map((x) => x.id)).toEqual(['t5']);
    expect(afterMerge(FIVE)).toBeNull();
  });
  it('gives a new task the next free id', () => expect(newTaskId(FIVE)).toBe('t6'));
});
