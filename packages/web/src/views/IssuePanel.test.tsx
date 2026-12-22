import { fireEvent, screen, within } from '@testing-library/react';

import { renderUi, stubApi } from '@/features/workspace-tabs/test-utils';

import { IssuePanel } from './IssuePanel';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => '/',
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('@agent-hub/ui/lib/material', () => ({ useMaterial: (on: boolean) => on }));

const DIFF = {
  files: [
    { path: 'a.py', status: 'M', added: 1, removed: 0 },
    { path: 'b.py', status: 'A', added: 3, removed: 0 },
  ],
};

/** The fixture's HUB-12: a Desktop conversation, a hub run (handling it) and a Codex run. */
function sample() {
  const api = stubApi({ 'GET /api/v2/workspaces/w_r_hub12a/diff': DIFF });
  const b = api.board;
  const i = b.issues.find((x) => x.id === 'i_hub12')!;
  for (const w of i.workspaces) w.live = w.id === 'w_r_hub12a';
  return { api, b, i };
}
const tabNames = (panel: HTMLElement) =>
  within(within(panel).getByRole('tablist', { name: 'Task' }))
    .getAllByRole('tab')
    .map((x) => x.textContent);

afterEach(() => vi.unstubAllGlobals());

describe.each(['board-v2', 'material3'] as const)('task panel tabs (%s)', (skin) => {
  it('Conversation comes first and is open; then Activity, Changes with its count, Git and the rest', async () => {
    const { b, i } = sample();
    renderUi(<IssuePanel board={b} issue={i} onClose={() => {}} />, skin);
    const panel = screen.getByRole('complementary', { name: 'Task details' });
    expect(tabNames(panel).slice(0, 2)).toEqual(['Conversation', 'Activity']);
    expect(await within(panel).findByRole('tab', { name: 'Changes 2' })).toBeInTheDocument();
    expect(tabNames(panel)).toEqual([
      'Conversation',
      'Activity',
      'Changes 2',
      'Git',
      'Processes',
      'Preview',
    ]);
    expect(within(panel).getByRole('tab', { name: 'Conversation' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    // the status row, the details and More sit above the tabs
    const order = [...panel.children].map((c) => c.className);
    expect(order.indexOf('pstat')).toBeLessThan(order.indexOf('pgrid'));
    expect(order.indexOf('pgrid')).toBeLessThan(order.indexOf('pmore'));
    expect(order.indexOf('pmore')).toBeLessThan(order.indexOf('ptabs'));
  });

  it("Conversation lists the task's conversations; one of them is the one the tabs follow", async () => {
    const { b, i } = sample();
    renderUi(<IssuePanel board={b} issue={i} onClose={() => {}} />, skin);
    const panel = screen.getByRole('complementary', { name: 'Task details' });
    const body = panel.querySelector('.pbody')!;
    expect(body).toHaveTextContent('Runs');
    const blocks = [...body.querySelectorAll<HTMLElement>('.ws')];
    expect(blocks).toHaveLength(i.workspaces.length);
    // the handling one (the live hub run) is current; no per-conversation tab strip any more
    expect(blocks.filter((x) => x.classList.contains('on'))).toHaveLength(1);
    expect(body.querySelector('.ws.on')).toHaveTextContent('Agent Hub dispatch');
    expect(body.querySelector('.wtabs')).toBeNull();
    expect(screen.queryByRole('tab', { name: 'Overview' })).toBeNull();
    // pick the Desktop conversation: it becomes current and the tabs follow it (no processes there)
    const desk = blocks.find((x) => x.textContent!.includes('Desktop conversation'))!;
    fireEvent.click(within(desk).getByText('Chat on the board'));
    expect(body.querySelector('.ws.on')).toHaveTextContent('Desktop conversation');
    expect(tabNames(panel)).not.toContain('Processes');
    expect(tabNames(panel)[0]).toBe('Conversation');
  });

  it('Activity holds the history; the other tabs show the workspace view', async () => {
    const { b, i } = sample();
    renderUi(<IssuePanel board={b} issue={i} onClose={() => {}} />, skin);
    const panel = screen.getByRole('complementary', { name: 'Task details' });
    fireEvent.click(within(panel).getByRole('tab', { name: 'Activity' }));
    expect(within(panel).getByRole('tab', { name: 'Activity' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    expect(panel.querySelector('.pbody .rlist')).not.toBeNull();
    expect(panel.querySelector('.pbody .ws')).toBeNull();
    fireEvent.click(await within(panel).findByRole('tab', { name: /^Changes/ }));
    expect(panel.querySelector('.pbody .rlist')).toBeNull();
    // Message the agent belongs to Conversation: it brings that tab back with the message box
    fireEvent.click(within(panel).getByText('Message the agent'));
    expect(within(panel).getByRole('tab', { name: 'Conversation' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
  });

  it('a task nobody works on still has Conversation (Not dispatched) and Activity', () => {
    const { b, i } = sample();
    renderUi(<IssuePanel board={b} issue={{ ...i, workspaces: [] }} onClose={() => {}} />, skin);
    const panel = screen.getByRole('complementary', { name: 'Task details' });
    expect(tabNames(panel)).toEqual(['Conversation', 'Activity']);
    expect(panel.querySelector('.pbody')).toHaveTextContent('Not dispatched');
    expect(within(panel).getByText('Not dispatched', { selector: '.pnone' })).toBeInTheDocument();
  });
});
