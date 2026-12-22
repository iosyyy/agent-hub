import type { Claim, Issue } from '@shared/types';
import { fireEvent, render } from '@testing-library/react';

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

const row = (container: HTMLElement, label: string) =>
  [...container.querySelectorAll<HTMLElement>('.row')].find(
    (r) => r.firstElementChild?.textContent === label,
  );

describe.each(['board-v2', 'material3'] as const)('task panel rows (%s)', (skin) => {
  afterEach(() => localStorage.removeItem('agent-hub.panel-more'));

  it('one status row: the pill, a green "Live from the agent" with the detail in its tooltip, the progress', () => {
    const issue: Issue = {
      ...base,
      column: 'running',
      state_guessed: true,
      state_source: 'hook',
      claims: [{ ...claim, progress: '3/5' }],
    };
    const { container } = render(
      <Wrap skin={skin}>
        <PanelRows board={b} issue={issue} />
      </Wrap>,
    );
    const stat = container.querySelector('.pstat')!;
    expect(stat.querySelector('.stpill')).toHaveTextContent('In progress ▾');
    expect(stat.querySelector('.stpill')).toHaveAttribute('aria-haspopup', 'dialog');
    const src = stat.querySelector('.stsrc')!;
    expect(src).toHaveClass('is-live');
    expect(src).toHaveTextContent('Live from the agent');
    expect(src).toHaveAttribute('title', "Reported by the agent's hooks");
    expect(stat.querySelector('.pprog')).toHaveTextContent('3/5');
    expect(stat.querySelector('[role="progressbar"]')).toHaveAttribute('aria-valuenow', '60');
    // the separate chips are gone
    expect(container.textContent).not.toContain('reported by hook');
    expect(container.textContent).not.toContain('status inferred');
    expect(container.querySelector('.pstat .tag')).toBeNull();
    expect(row(container, 'Status')).toBeUndefined();
  });

  it('an agent report through MCP reads the same, with its own tooltip', () => {
    const { container } = render(
      <Wrap skin={skin}>
        <PanelRows board={b} issue={{ ...base, state_guessed: false, state_source: 'agent' }} />
      </Wrap>,
    );
    expect(container.querySelector('.stsrc.is-live')).toHaveAttribute(
      'title',
      'Reported by the agent itself',
    );
  });

  it('an inferred state says "From records" in grey; a recorded one says nothing; no progress, no bar', () => {
    const guessed: Issue = { ...base, state_guessed: true, state_source: 'inferred', claims: [] };
    const { container, unmount } = render(
      <Wrap skin={skin}>
        <PanelRows board={b} issue={guessed} />
      </Wrap>,
    );
    const src = container.querySelector('.stsrc')!;
    expect(src).not.toHaveClass('is-live');
    expect(src).toHaveTextContent('From records');
    expect(src).toHaveAttribute('title', 'Inferred from records');
    expect(container.querySelector('.pprog')).toBeNull();
    unmount();
    const r = render(
      <Wrap skin={skin}>
        <PanelRows board={b} issue={{ ...base, state_guessed: false, state_source: 'record' }} />
      </Wrap>,
    );
    expect(r.container.querySelector('.stsrc')).toBeNull();
  });

  it('Latest progress: the last status sentence, when and who; the whole claim is the tooltip', () => {
    const older: Claim = { ...claim, session: 'sess-0', text: 'Reading the code', updated_at: b.now - 900 };
    const issue: Issue = { ...base, state_source: 'hook', claims: [older, claim] };
    const { container } = render(
      <Wrap skin={skin}>
        <PanelRows board={b} issue={issue} />
      </Wrap>,
    );
    const card = container.querySelector('.plast')!;
    expect(card.querySelector('.plast-h')).toHaveTextContent('Latest progress · 2 min ago · Codex');
    expect(card.querySelector('.plast-t')).toHaveTextContent('Writing tests');
    expect(card).toHaveAttribute('title', claimText(claim, b.now));
    // it replaces the Claim rows: one card, the newest sentence only
    expect(container.querySelectorAll('.plast')).toHaveLength(1);
    expect(container.textContent).not.toContain('Reading the code');
    expect(container.textContent).not.toContain('Declared by the agent');
    expect(row(container, 'Claim')).toBeUndefined();
  });

  it('Latest progress falls back to the latest step; nothing to say, no card', () => {
    const { container, unmount } = render(
      <Wrap skin={skin}>
        <PanelRows board={b} issue={{ ...base, claims: [], last_step: 'Running the tests' }} />
      </Wrap>,
    );
    expect(container.querySelector('.plast-h')).toHaveTextContent(/^Latest progress$/);
    expect(container.querySelector('.plast-t')).toHaveTextContent('Running the tests');
    unmount();
    const r = render(
      <Wrap skin={skin}>
        <PanelRows board={b} issue={{ ...base, claims: [], last_step: '' }} />
      </Wrap>,
    );
    expect(r.container.querySelector('.plast')).toBeNull();
  });

  it('details are Owner, Type, Priority, Tags, Requirement, PR; one ✦ after what the agent set', () => {
    const issue: Issue = {
      ...base,
      category: 'frontend',
      category_source: 'agent',
      priority: 'high',
      priority_source: 'user',
      tags: ['t_fe'],
      tags_source: 'agent',
    };
    const { container } = render(
      <Wrap skin={skin}>
        <PanelRows board={b} issue={issue} />
      </Wrap>,
    );
    const grid = container.querySelector('.pgrid')!;
    expect([...grid.querySelectorAll('.row')].map((r) => r.firstElementChild!.textContent)).toEqual([
      'Owner',
      'Type',
      'Priority',
      'Tags',
      'Requirement',
      'PR',
    ]);
    const mark = row(container, 'Type')!.querySelector('.byagent')!;
    expect(mark).toHaveTextContent('✦');
    expect(mark).toHaveAttribute('title', 'Set by the agent; your change locks it');
    expect(mark).toHaveAttribute('aria-label', 'Set by the agent; your change locks it');
    expect(row(container, 'Tags')!.querySelectorAll('.byagent')).toHaveLength(1);
    expect(row(container, 'Priority')!.querySelector('.byagent')).toBeNull(); // the user's own pick
    expect(container.textContent).not.toContain('chosen by the agent');
    // Owner: the handling conversation's model and where it runs
    const w = base.workspaces[0]!;
    expect(row(container, 'Owner')).toHaveTextContent(w.model || 'Unknown model');
  });

  it('More is closed until opened, holds the less-used fields, and the choice is remembered', () => {
    const view = () =>
      render(
        <Wrap skin={skin}>
          <PanelRows board={b} issue={base} />
        </Wrap>,
      );
    const first = view();
    const more = first.getByRole('button', { name: /More \(repo, parent task, estimate, relations\)/ });
    expect(more).toHaveAttribute('aria-expanded', 'false');
    for (const label of ['Repo', 'Parent task', 'Estimate', 'Relations'])
      expect(row(first.container, label)).toBeUndefined();
    fireEvent.click(more);
    expect(more).toHaveAttribute('aria-expanded', 'true');
    for (const label of ['Repo', 'Parent task', 'Estimate', 'Relations'])
      expect(row(first.container, label)).toBeDefined();
    expect(first.container.querySelector('.pmore-c')).toHaveTextContent('Docs and designs');
    expect(localStorage.getItem('agent-hub.panel-more')).toBe('1');
    first.unmount();
    // another task's panel (a fresh mount) opens with More as it was left
    const second = view();
    expect(second.getByRole('button', { name: /^.? ?More/ })).toHaveAttribute('aria-expanded', 'true');
    expect(row(second.container, 'Estimate')).toBeDefined();
    fireEvent.click(second.getByRole('button', { name: /^.? ?More/ }));
    expect(localStorage.getItem('agent-hub.panel-more')).toBe('0');
    expect(row(second.container, 'Estimate')).toBeUndefined();
  });
});

describe('PanelRows: a task the hub filed itself', () => {
  it('says Filed by AI with the reason in the tooltip and offers Undo', () => {
    const p = b.projects[0]!;
    const issue: Issue = {
      ...base,
      project_id: p.id,
      membership: { source: 'ai', evidence: 'Filed by AI: same assistant work', locked: false },
    };
    const { container, getByText } = render(
      <Wrap skin="board-v2">
        <PanelRows board={b} issue={issue} />
      </Wrap>,
    );
    const tag = container.querySelector('.tag.ai');
    expect(tag?.textContent).toBe('Filed by AI');
    expect(tag?.getAttribute('title')).toBe('Filed by AI: same assistant work');
    expect(getByText('Undo')).toBeTruthy();
    expect(container.textContent).not.toContain('Auto-filed');
  });

  it('shows nothing of the kind for a task the user filed', () => {
    const p = b.projects[0]!;
    const issue: Issue = {
      ...base,
      project_id: p.id,
      membership: { source: 'manual', evidence: 'set by you', locked: true },
    };
    const { container } = render(
      <Wrap skin="board-v2">
        <PanelRows board={b} issue={issue} />
      </Wrap>,
    );
    expect(container.querySelector('.tag.ai')).toBeNull();
    expect(container.textContent).not.toContain('Undo');
  });
});

describe('claimText', () => {
  it('names a session that is no longer running', () => {
    expect(
      claimText(
        { ...claim, agent: 'claude', title: '', issue_key: '', theme: null, text: '', live: false },
        b.now,
      ),
    ).toBe('Claude · Filed under the requirement "Copy the Jira board" · 2 min ago · Conversation ended');
  });
});
