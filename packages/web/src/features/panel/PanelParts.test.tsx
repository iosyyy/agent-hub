import type { Claim, Issue } from '@shared/types';
import { render } from '@testing-library/react';

import { fixtureBoard } from '@/lib/api';
import { claimText } from '@/lib/board';
import { Wrap } from '@/test-utils';

import { PanelRows } from './PanelParts';

vi.mock('@agent-hub/ui/lib/material', () => ({ useMaterial: (on: boolean) => on }));

const b = fixtureBoard();
const base = b.issues.find((i) => i.id === 'i_local_0f0f0f0f')!;
const claim: Claim = {
  session: 'sess-1',
  agent: 'codex',
  issue_id: base.id,
  issue_key: 'HUB-1',
  requirement_id: 'p_x',
  requirement: 'Copy the Jira board',
  theme: 'Frontend',
  text: 'Writing tests',
  state: 'running',
  claimed_at: b.now - 120,
  updated_at: b.now - 120,
  forced: false,
  title: 'Board',
  live: true,
};

describe.each(['board-v2', 'material3'] as const)(
  'PanelRows state source and claims (%s)',
  (skin) => {
    it('shows "reported by hook" instead of status inferred and one Declared by the agent itself line per claim', () => {
      const issue: Issue = { ...base, state_guessed: true, state_source: 'hook', claims: [claim] };
      const { container } = render(
        <Wrap skin={skin}>
          <PanelRows board={b} issue={issue} />
        </Wrap>,
      );
      expect(container.textContent).toContain('reported by hook');
      expect(container.textContent).not.toContain('status inferred');
      expect(container.textContent).toContain('Declared by the agent itself');
      expect(container.textContent).toContain(
        'Codex "Board" · Claimed HUB-1, Filed under the requirement "Copy the Jira board" (Frontend) · “Writing tests” · 2 min ago',
      );
    });

    it('keeps status inferred and no Claim row without hooks or claims', () => {
      const issue: Issue = { ...base, state_guessed: true, state_source: 'inferred', claims: [] };
      const { container } = render(
        <Wrap skin={skin}>
          <PanelRows board={b} issue={issue} />
        </Wrap>,
      );
      expect(container.textContent).toContain('status inferred');
      expect(container.textContent).not.toContain('Claim');
    });
  },
);

describe('claimText', () => {
  it('names a session that is no longer running', () => {
    expect(
      claimText(
        { ...claim, agent: 'claude', title: '', issue_key: '', theme: null, text: '', live: false },
        b.now,
      ),
    ).toBe('Claude · Filed under the requirement "Copy the Jira board" · 2 min ago · The conversation is no longer running');
  });
});
