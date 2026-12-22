import type { Pr } from '@shared/types';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { PrList } from './PrList';

const pr = (number: number, state: string, day: number) =>
  ({ url: `https://github.com/ExampleOrg/acme/pull/${number}`, number, state, repo: 'acme', updated_at: `2026-12-0${day}T10:00:00Z` }) as Pr;

describe('PrList', () => {
  it('open PRs first, then the two latest past ones; "N more" shows the rest', () => {
    render(<PrList linkClass="plain" prs={[pr(1, 'MERGED', 1), pr(2, 'MERGED', 2), pr(3, 'CLOSED', 3), pr(4, 'MERGED', 4), pr(5, 'OPEN', 1)]} />);
    const nums = () => screen.getAllByRole('link').map((a) => a.textContent);
    expect(nums()).toEqual(['#5', '#4', '#3']);
    fireEvent.click(screen.getByRole('button', { name: '2 more' }));
    expect(nums()).toEqual(['#5', '#4', '#3', '#2', '#1']);
    expect(screen.queryByRole('button')).toBeNull();
  });
});
