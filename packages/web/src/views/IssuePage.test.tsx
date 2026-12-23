import { fireEvent, screen, within } from '@testing-library/react';

import { type Shell, ShellContext } from '@/components/shell-context';
import { renderUi, stubApi } from '@/features/workspace-tabs/test-utils';
import { useUrlState } from '@/lib/url-state';

import { IssuePageView } from './IssuePage';
import { IssuePanel } from './IssuePanel';

const push = vi.fn();
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push, replace: vi.fn() }),
  usePathname: () => '/issue',
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('@agent-hub/ui/lib/material', () => ({ useMaterial: (on: boolean) => on }));

/** The fixture's HUB-12 as the draft's sample: in space HUB, reported by a hook, with a merged PR and a progress claim. */
function sample() {
  const api = stubApi({});
  const b = api.board;
  b.spaces = [
    { key: 'HUB', name: 'Agent Hub', color: '#6cc3e0', issue_count: 3, waiting: 0, running: 1 },
  ];
  const i = b.issues.find((x) => x.id === 'i_hub12')!;
  Object.assign(i, {
    space: 'HUB',
    seq: 1,
    body: 'Group every conversation on this machine by requirement on a Jira-style board.',
    state_source: 'hook',
    category: 'frontend',
    category_source: 'agent',
    priority: 'high',
    priority_source: 'user',
    estimate: 3,
    created_at: b.now - 3 * 86400,
    claims: [
      {
        session: 's',
        agent: 'claude',
        issue_id: i.id,
        issue_key: 'HUB-1',
        requirement_id: null,
        requirement: '',
        theme: null,
        text: '',
        state: 'running',
        claimed_at: b.now - 60,
        updated_at: b.now - 30,
        forced: false,
        progress: '90',
      },
    ],
  });
  // the hub run handles it (one live workspace), with a merged PR
  for (const w of i.workspaces) w.live = w.id === 'w_r_hub12a';
  const run = i.workspaces.find((w) => w.id === 'w_r_hub12a')!;
  run.prs = [
    {
      ...b.issues.flatMap((x) => x.workspaces).flatMap((w) => w.prs)[0]!,
      number: 12,
      state: 'MERGED',
      url: 'https://example.com/pull/12',
    },
  ];
  return { api, b, i };
}

function shell(over: Partial<Shell> = {}): Shell {
  return {
    openNew: vi.fn(),
    openProject: vi.fn(),
    openPalette: vi.fn(),
    openHelp: vi.fn(),
    openDispatch: vi.fn(),
    openHandover: vi.fn(),
    openDoc: vi.fn(),
    pick: vi.fn(),
    fixture: false,
    ...over,
  };
}

describe('task page (design/issue-page.html)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    useUrlState.setState({ id: '', issue: '', skin: '', fixture: false });
    push.mockReset();
  });

  it.each(['board-v2', 'material3'] as const)(
    "renders the draft's parts with the panel's fields (%s)",
    async (skin) => {
      sample();
      useUrlState.setState({ id: 'HUB-1' }); // a task ID works as well as the issue id
      renderUi(<IssuePageView />, skin);
      expect(screen.getByText('Loading…')).toBeInTheDocument();
      const page = await screen.findByTestId('issuepage');
      // crumb: project / requirement / ID, then Back to the board panel (the board with this task's panel) · ⋯
      const crumb = within(page).getByRole('navigation', { name: 'Location' });
      expect(crumb).toHaveTextContent('Agent Hub / Agent Hub local workspace / HUB-1');
      expect(within(crumb).getByRole('link', { name: 'HUB-1' })).toHaveAttribute(
        'href',
        '/issue?id=i_hub12',
      );
      expect(within(crumb).getByRole('link', { name: 'Agent Hub local workspace' })).toHaveAttribute(
        'href',
        '/project?id=p_agent-hub',
      );
      expect(within(page).getByRole('link', { name: '⤡ Board panel' })).toHaveAttribute(
        'href',
        '/?issue=i_hub12',
      );
      expect(page.querySelector('.iptitle h1')).toHaveTextContent(
        'Agent Hub: split the P0 core into modules + security baseline',
      );
      expect([...page.querySelectorAll('.ipacts button')].map((x) => x.textContent)).toEqual([
        '+ Subtask',
        '🔗 Link a task',
        '▶ Dispatch',
      ]);
      expect(within(page).getByRole('region', { name: 'Description' })).toHaveTextContent(
        'Group every conversation on this machine by requirement on a Jira-style board.',
      );
      // Subtasks: count, bar, one row per child with type, ID (to its own page), title, status, agent
      const subs = within(page).getByRole('region', { name: 'Subtasks' });
      const rows = [...subs.querySelectorAll('.iprow')];
      expect(rows.length).toBe(2);
      expect(subs.querySelector('.ipcount')).toHaveTextContent(/^\d\/2 done$/);
      expect(rows.map((r) => r.querySelector('.ipkey')!.getAttribute('href'))).toEqual(
        rows.map((r) => `/issue?id=${r.getAttribute('data-issue-row')}`),
      );
      expect(rows.every((r) => r.querySelector('.catchip') && r.querySelector('.stchip'))).toBe(
        true,
      );
      // tabs: Conversation first selected (the handling run has a conversation); Processes applies to a hub run
      const tabs = within(page).getByRole('tablist', { name: 'Task' });
      expect(
        within(tabs)
          .getAllByRole('tab')
          .map((t) => t.textContent),
      ).toEqual(['Conversation', 'Activity', 'Changes', 'Git', 'Processes']);
      expect(within(tabs).getByRole('tab', { name: 'Conversation' })).toHaveAttribute(
        'aria-selected',
        'true',
      );
      expect(within(tabs).getByRole('tab', { name: 'Processes' })).toBeEnabled();
      fireEvent.click(within(tabs).getByRole('tab', { name: 'Activity' }));
      expect(
        within(page).getByRole('tabpanel', { name: 'Activity' }).querySelector('.h1it'),
      ).not.toBeNull();
      // right column: status chip + where the state came from, the Details rows, the footer
      const side = within(page).getByRole('complementary', { name: 'Task details' });
      expect(side.querySelector('.ipstat')).toHaveTextContent('In progress ▾');
      // the same dot-and-phrase as the panel, the detail in its tooltip
      expect(side.querySelector('.stsrc.is-live')).toHaveTextContent('Live from the agent');
      expect(side.querySelector('.stsrc')).toHaveAttribute('title', "Reported by the agent's hooks");
      const row = (label: string) =>
        [...side.querySelectorAll('.ipf')].find((r) => r.firstElementChild?.textContent === label)!;
      expect(row('Agent')).toHaveTextContent('Opus 5.5 · Agent Hub dispatch');
      expect(row('Agent').querySelector('.agent-logo')).toHaveAttribute(
        'data-vendor',
        'claude',
      );
      expect(row('Type').querySelector('.catchip')).toHaveTextContent('Frontend');
      expect(row('Type').querySelector('.byagent')).toHaveTextContent('✦'); // the agent set it
      expect(row('Type')).not.toHaveTextContent('chosen by the agent');
      expect(row('Priority').querySelector('.prio')).toHaveTextContent('High');
      expect(row('Priority').querySelector('.byagent')).toBeNull();
      expect(row('Progress')).toHaveTextContent('90%');
      expect(row('Progress').querySelector('[role="progressbar"]')).toHaveAttribute(
        'aria-valuenow',
        '90',
      );
      expect(row('Estimate')).toHaveTextContent('3 pts');
      expect(row('Requirement')).toHaveTextContent('Agent Hub local workspace');
      expect(row('Parent task')).toHaveTextContent('None');
      expect(row('PR')).toHaveTextContent('#12 Merged');
      expect(side.querySelector('.ipfoot')).toHaveTextContent(
        /^Created \d\d-\d\d · Updated .+ · created by a hook$/,
      );
    },
  );

  it.each(['board-v2', 'material3'] as const)(
    '100% while still In progress reads "Wrapping up" under the bar; not once the task has moved on (%s)',
    async (skin) => {
      const { i } = sample();
      i.claims![0]!.progress = '100';
      i.column = 'running';
      useUrlState.setState({ id: 'i_hub12' });
      const first = renderUi(<IssuePageView />, skin);
      const row = async () => {
        const page = await screen.findByTestId('issuepage');
        return [...page.querySelectorAll('.ipside .ipf')].find(
          (r) => r.firstElementChild?.textContent === 'Progress',
        )!;
      };
      expect(await row()).toHaveTextContent('100%Wrapping up');
      expect((await row()).querySelector('.ipwrap')).toHaveTextContent('Wrapping up');
      expect((await row()).querySelector('.ipv')).toHaveAttribute(
        'title',
        'Progress 100% · Wrapping up',
      );
      expect((await row()).querySelector('[role="progressbar"]')).toHaveAttribute(
        'aria-valuenow',
        '100',
      );
      first.unmount();

      const { i: moved } = sample();
      moved.claims![0]!.progress = '100';
      moved.column = 'review';
      renderUi(<IssuePageView />, skin);
      expect(await row()).toHaveTextContent('100%');
      expect(await row()).not.toHaveTextContent('Wrapping up');
    },
  );

  it("the panel's editors work here: status, type, ⋯ and Assigned agent open their pickers", async () => {
    sample();
    const sh = shell();
    useUrlState.setState({ id: 'i_hub12' });
    renderUi(
      <ShellContext.Provider value={sh}>
        <IssuePageView />
      </ShellContext.Provider>,
    );
    const page = await screen.findByTestId('issuepage');
    const pick = sh.pick as ReturnType<typeof vi.fn>;
    fireEvent.click(page.querySelector('.ipstat')!);
    expect(pick.mock.lastCall![0].title).toBe('Column');
    fireEvent.click(within(page).getByRole('button', { name: 'More actions' }));
    expect(pick.mock.lastCall![0].groups[0].items.map((x: { label: string }) => x.label)).toEqual([
      'Open in Claude',
      'Stop 2 runs',
      'Link a doc…',
      'Archive',
    ]);
    pick.mock.lastCall![0].onPick('doc');
    expect(sh.openDoc).toHaveBeenCalledWith({ issue_id: 'i_hub12' });
    // three agents work on it: Assigned agent picks which one the tabs follow
    fireEvent.click(page.querySelector('.ipagent')!);
    const req = pick.mock.lastCall![0];
    expect(req.title).toBe('Show agent');
    expect(req.groups[0].items).toHaveLength(3);
    req.onPick('w_hub12');
    expect(await within(page).findByText('Opus 5.5 · Desktop conversation')).toBeInTheDocument();
    expect(within(page).getByRole('tab', { name: 'Processes' })).toBeDisabled(); // a Desktop session has no processes
    fireEvent.click(within(page).getByRole('button', { name: '+ Subtask' }));
    expect(sh.openNew).toHaveBeenCalledWith({ parent_id: 'i_hub12', project_id: 'p_agent-hub' });
  });

  it('a task that is not on the board says so', async () => {
    stubApi({});
    useUrlState.setState({ id: 'NOPE-9' });
    renderUi(<IssuePageView />);
    expect(await screen.findByText('Task not found')).toBeInTheDocument();
    expect(screen.getByText(/"NOPE-9" may have been merged, archived or renumbered/)).toBeInTheDocument();
  });

  it.each(['board-v2', 'material3'] as const)(
    'the side panel opens the page from Open in a new page next to ✕ (%s)',
    (skin) => {
      const { b, i } = sample();
      useUrlState.setState({ skin: 'board-v2' });
      const r = renderUi(<IssuePanel board={b} issue={i} onClose={() => {}} />, skin);
      const btn =
        skin === 'material3'
          ? r.container.querySelector('[aria-label="Open in a new page"]')!
          : screen.getByRole('button', { name: 'Open in a new page' });
      fireEvent.click(btn);
      expect(push).toHaveBeenCalledWith('/issue?id=i_hub12&skin=board-v2');
      // the crumb's task ID links to the page too (⌘ / Ctrl-click); a plain click keeps the panel
      const id = within(r.container.querySelector('.pcrumb') as HTMLElement).getByRole('link', {
        name: 'HUB-1',
      });
      expect(id).toHaveAttribute('href', '/issue?id=i_hub12&skin=board-v2');
      expect(fireEvent.click(id)).toBe(false); // default prevented
    },
  );
});
