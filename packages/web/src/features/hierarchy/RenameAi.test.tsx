import type { Project } from '@shared/types';
import { act, fireEvent, screen, within } from '@testing-library/react';

import type { PickRequest, Shell } from '@/components/shell-context';
import { ShellContext } from '@/components/shell-context';
import { Sidebar } from '@/components/Sidebar';
import { useUrlState } from '@/lib/url-state';
import { ProjectView } from '@/views/ProjectView';

import { apiError, renderUi, stubApi } from '../workspace-tabs/test-utils';
import { renameFlagged, ReqMenu } from './RenameAi';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => '/project',
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('@agent-hub/ui/lib/material', () => ({ useMaterial: (on: boolean) => on }));

const OLD = 'please take over the report page chat and make the charts load faster';

function shellWith(picks: PickRequest[], fixture = false): Shell {
  return {
    openNew: vi.fn(),
    openProject: vi.fn(),
    openPalette: vi.fn(),
    openHelp: vi.fn(),
    openDispatch: vi.fn(),
    openHandover: vi.fn(),
    openDoc: vi.fn(),
    pick: (r) => picks.push(r),
    fixture,
  };
}

function setup(routes: Record<string, unknown> = {}, source: Project['title_source'] = 'auto') {
  const api = stubApi({
    'POST /api/v2/projects/p_x/suggest-name': { ok: true, name: 'Faster report charts', cost: 0.02 },
    'PATCH /api/v2/projects/p_x': { ok: true },
    ...(routes as Record<string, object>),
  });
  const p: Project = { ...api.board.projects[0]!, id: 'p_x', key: '', title: OLD, title_source: source };
  const picks: PickRequest[] = [];
  renderUi(
    <ShellContext.Provider value={shellWith(picks)}>
      <ReqMenu p={p} fixture={false} />
    </ShellContext.Provider>,
  );
  const ask = () => {
    fireEvent.click(screen.getByRole('button', { name: 'More actions' }));
    const menu = picks.at(-1)!;
    expect(menu.groups[0]!.items.map((x) => x.label)).toEqual(['Rename with AI']);
    act(() => menu.onPick('rename-ai', { value: 'rename-ai', label: '' }));
  };
  const writes = () =>
    api.calls
      .filter((x) => x.method !== 'GET')
      .map((x) => `${x.method} ${x.url} ${JSON.stringify(x.body)}`);
  return { api, ask, writes, picks };
}

describe('Rename with AI', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('flags only a name nobody gave; a typed or agent-given name is offered the action unflagged', () => {
    expect(renameFlagged({ title: OLD, title_source: 'auto' })).toBe(true);
    expect(renameFlagged({ title: OLD, title_source: 'user' })).toBe(false);
    expect(renameFlagged({ title: OLD, title_source: 'agent' })).toBe(false);
    expect(renameFlagged({ title: '', title_source: 'auto' })).toBe(false); // Untitled: nothing to rename from
    expect(renameFlagged({ title: OLD })).toBe(false);
  });

  it('asks only after the click, shows the proposal, and saves on Accept', async () => {
    const { ask, writes } = setup();
    expect(screen.getByRole('button', { name: 'More actions' })).toHaveClass('flag');
    expect(writes()).toEqual([]); // rendering or opening the menu never calls the AI
    fireEvent.click(screen.getByRole('button', { name: 'More actions' }));
    expect(writes()).toEqual([]);
    ask();
    const dlg = await screen.findByRole('dialog', { name: 'Rename with AI' });
    expect(within(dlg).getByText(OLD)).toBeInTheDocument();
    expect(await within(dlg).findByText('Faster report charts')).toBeInTheDocument();
    expect(writes()).toEqual(['POST /api/v2/projects/p_x/suggest-name {}']); // nothing saved yet
    expect(within(dlg).getAllByRole('button').map((b) => b.textContent)).toEqual(['Cancel', 'Edit', 'Accept']);
    fireEvent.click(within(dlg).getByRole('button', { name: 'Accept' }));
    await vi.waitFor(() =>
      expect(writes().at(-1)).toBe(
        `PATCH /api/v2/projects/p_x ${JSON.stringify({ title: 'Faster report charts' })}`,
      ),
    );
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(await screen.findByText('Renamed to "Faster report charts"')).toBeInTheDocument();
  });

  it('Edit turns the proposal into a field; Save keeps the edited name', async () => {
    const { ask, writes } = setup({}, 'user');
    expect(screen.getByRole('button', { name: 'More actions' })).not.toHaveClass('flag');
    ask();
    const dlg = await screen.findByRole('dialog', { name: 'Rename with AI' });
    fireEvent.click(await within(dlg).findByRole('button', { name: 'Edit' }));
    const field = within(dlg).getByRole('textbox');
    expect(field).toHaveValue('Faster report charts');
    fireEvent.change(field, { target: { value: '  Report charts  ' } });
    fireEvent.click(within(dlg).getByRole('button', { name: 'Save' }));
    await vi.waitFor(() =>
      expect(writes().at(-1)).toBe(`PATCH /api/v2/projects/p_x ${JSON.stringify({ title: 'Report charts' })}`),
    );
  });

  it('Cancel saves nothing, also while the AI is still answering', async () => {
    let answer: (name: string) => void = () => undefined;
    const { api, ask, writes } = setup();
    // the AI takes its time: the next request stays open until the test answers it
    api.fn.mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          answer = (name) => resolve(new Response(JSON.stringify({ ok: true, name, cost: 0 })));
        }),
    );
    ask();
    const dlg = await screen.findByRole('dialog', { name: 'Rename with AI' });
    expect(within(dlg).getByRole('status')).toHaveTextContent('Asking the AI for a name…');
    fireEvent.click(within(dlg).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    await act(async () => {
      answer('Too late');
      await Promise.resolve();
    });
    expect(screen.queryByRole('dialog')).toBeNull(); // the late answer opens nothing
    expect(writes().filter((w) => w.startsWith('PATCH'))).toEqual([]);
  });

  it('says why when the AI has no answer', async () => {
    const { ask, writes } = setup({
      'POST /api/v2/projects/p_x/suggest-name': () => {
        throw apiError(409, 'No tasks to name it from');
      },
    });
    ask();
    expect(await screen.findByText('No tasks to name it from')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(writes().filter((w) => w.startsWith('PATCH'))).toEqual([]);
  });
});

describe('where the action lives', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    useUrlState.setState({ id: '' });
  });

  it.each(['board-v2', 'material3'] as const)(
    'requirement page header (%s): the menu, plus a visible hint on a name that came from a conversation',
    async (skin) => {
      const api = stubApi({});
      const [auto, typed] = api.board.projects;
      auto!.title_source = 'auto';
      typed!.title_source = 'user';
      useUrlState.setState({ id: auto!.id });
      const picks: PickRequest[] = [];
      const view = renderUi(
        <ShellContext.Provider value={shellWith(picks)}>
          <ProjectView />
        </ShellContext.Provider>,
        skin,
      );
      const titleOf = (root: HTMLElement) =>
        vi.waitFor(() => {
          const node = root.querySelector<HTMLElement>('.rtitle');
          if (!node) throw new Error('the requirement page has not loaded yet');
          return node;
        });
      const title = await titleOf(view.container);
      expect(within(title).getByRole('button', { name: 'Rename with AI' })).toBeInTheDocument();
      expect(within(title).getByRole('button', { name: 'More actions' })).toHaveClass('flag');
      view.unmount();
      useUrlState.setState({ id: typed!.id });
      const again = renderUi(
        <ShellContext.Provider value={shellWith(picks)}>
          <ProjectView />
        </ShellContext.Provider>,
        skin,
      );
      const second = await titleOf(again.container);
      expect(within(second).queryByRole('button', { name: 'Rename with AI' })).toBeNull();
      const menu = within(second).getByRole('button', { name: 'More actions' });
      expect(menu).not.toHaveClass('flag');
      fireEvent.click(menu);
      expect(picks.at(-1)!.groups[0]!.items.map((x) => x.label)).toEqual([
        'Rename',
        'Rename with AI',
        typed!.pinned ? 'Unpin' : 'Pin',
        'Archive',
      ]);
    },
  );

  it('sidebar requirement card: a menu button next to the card link', () => {
    const api = stubApi({});
    const picks: PickRequest[] = [];
    const { container } = renderUi(
      <ShellContext.Provider value={shellWith(picks)}>
        <Sidebar board={api.board} onNew={vi.fn()} onNewProject={vi.fn()} />
      </ShellContext.Provider>,
    );
    const cards = [...container.querySelectorAll('.s3-reqs .reqw')];
    expect(cards.length).toBeGreaterThan(0);
    for (const c of cards) {
      expect(c.querySelector('a.reqc')).not.toBeNull();
      expect(c.querySelector('a.reqc button')).toBeNull(); // the button is beside the link, not inside it
      expect(c.querySelector(':scope > button.reqmenu')).not.toBeNull();
    }
    fireEvent.click(cards[0]!.querySelector('button.reqmenu')!);
    expect(picks.at(-1)!.groups[0]!.items.map((x) => x.label)).toEqual(['Rename with AI']);
  });
});
