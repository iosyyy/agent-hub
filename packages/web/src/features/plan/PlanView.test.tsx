import type { PlanTask } from '@shared/types';
import { describe, expect, it } from 'vitest';

import { problem } from './PlanView';

const task = (f: Partial<PlanTask>) => ({ id: 't1', title: 'A', budget_usd: 1, deps: [], ...f }) as PlanTask;

describe('a draft', () => {
  it('is saved only when every task has a title and a budget', () => {
    expect(problem([task({})])).toBeNull();
    expect(problem([task({}), task({ title: '  ' })])).toBe('Every task needs a title');
    expect(problem([task({ budget_usd: 0 })])).toBe('Every task needs a budget');
  });
});
