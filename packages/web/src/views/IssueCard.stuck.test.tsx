import { render } from '@testing-library/react';

import { fixtureBoard } from '@/lib/api';
import { Wrap } from '@/test-utils';

import { IssueCard } from './IssueCard';

vi.mock('@agent-hub/ui/lib/material', () => ({ useMaterial: (on: boolean) => on }));

describe('IssueCard · maybe stuck', () => {
  const b = fixtureBoard();
  const running = b.issues.find((i) => i.column === 'running')!;

  for (const skin of ['board-v2', 'material3'] as const) {
    it(`a stuck task says so in the card's footer, with the minutes · ${skin}`, () => {
      const { container, rerender } = render(
        <Wrap skin={skin}>
          <IssueCard board={b} issue={{ ...running, stuck: true, stuck_min: 42 }} selected={false} onOpen={() => {}} />
        </Wrap>,
      );
      const mark = container.querySelector('.card .stuck')!;
      expect(mark.nextElementSibling).toHaveClass('meta'); // its own line, right above the meta row
      expect(mark).toHaveTextContent('Maybe stuck · 42 min');
      expect(mark).toHaveAttribute('title', 'Running, but no activity for 42 min');
      rerender(
        <Wrap skin={skin}>
          <IssueCard board={b} issue={running} selected={false} onOpen={() => {}} />
        </Wrap>,
      );
      expect(container.querySelector('.stuck')).toBeNull();
    });
  }
});
