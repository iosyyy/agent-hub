import type { Board } from '@shared/types';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

import { fixtureBoard } from '@/lib/api';
import { useUrlState } from '@/lib/url-state';
import { Wrap } from '@/test-utils';
import { IssueTitle, titleText } from '@/views/bits';

import { NewTaskDialog } from './NewTaskDialog';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn() }),
  usePathname: () => '/',
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('@agent-hub/ui/lib/material', () => ({ useMaterial: (on: boolean) => on }));

type Call = { method: string; url: string; body: Record<string, unknown> };

/** Answers like the API: a created task, a created requirement, a saved meta patch. */
function stubApi() {
  document.head.innerHTML = '<meta name="agent-hub-token" content="tok">';
  const calls: Call[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({
        method: init?.method ?? 'GET',
        url,
        body: init?.body ? JSON.parse(String(init.body)) : null,
      });
      const out = url.endsWith('/api/v2/projects')
        ? { ok: true, project_id: 'p_new' }
        : { ok: true, issue_id: 'i_new', run: { state: 'running' } };
      return new Response(JSON.stringify(out), { status: 200 });
    }),
  );
  return calls;
}

function open(skin: 'board-v2' | 'material3' = 'board-v2', change?: (b: Board) => void) {
  const board = fixtureBoard();
  board.capabilities = { ...board.capabilities!, dispatch: true, default_budget_usd: null };
  change?.(board);
  const onClose = vi.fn();
  const r = render(
    <Wrap skin={skin}>
      <NewTaskDialog open onClose={onClose} board={board} fixture={false} prefill={{}} />
    </Wrap>,
  );
  return { ...r, board, onClose };
}

const chip = (id: string) => document.querySelector<HTMLElement>(`.nt-chip[data-chip="${id}"]`)!;
const value = (id: string) => chip(id).querySelector('b')!.textContent;
/** Opens a chip's picker and clicks the row whose text matches. */
function pick(id: string, title: string, row: RegExp) {
  fireEvent.click(chip(id));
  const pop = screen.getByRole('dialog', { name: title });
  expect(chip(id)).toHaveAttribute('aria-expanded', 'true');
  fireEvent.click(within(pop).getByRole('option', { name: row }));
}
const created = (calls: Call[]) => calls.find((c) => c.url === '/api/v2/issues');
const metaOf = (calls: Call[]) => calls.find((c) => c.url === '/api/v2/issues/i_new/meta');
const pressDispatch = (init: KeyboardEventInit) =>
  act(() => {
    fireEvent.keyDown(document.body, { key: 'Enter', ...init });
  });

afterEach(() => {
  vi.unstubAllGlobals();
  document.head.innerHTML = '';
  useUrlState.setState({ space: '' });
});

describe('untitled tasks', () => {
  it('render Untitled (muted) until named', () => {
    const { container } = render(<IssueTitle title="" />);
    expect(container.querySelector('.untitled')).toHaveTextContent('Untitled');
    expect(
      render(<IssueTitle title="Has a title" />).container.querySelector('.untitled'),
    ).toBeNull();
    expect(titleText('  ')).toBe('Untitled');
    expect(titleText('x')).toBe('x');
  });
});

describe.each(['board-v2', 'material3'] as const)('New task dialog (%s)', (skin) => {
  it('shows the space › New task, the title and description, one chip per field with its default', () => {
    useUrlState.setState({ space: 'HUB' });
    open(skin, (b) => {
      b.spaces = [
        { key: 'HUB', name: 'Agent Hub', color: '#6cc3e0', issue_count: 3, waiting: 0, running: 1 },
      ];
    });
    expect(document.querySelector('.nt-crumb')).toHaveTextContent('Agent Hub›New task');
    expect(screen.getByPlaceholderText('Task title (empty: the agent names it)')).toHaveValue('');
    expect(screen.getByPlaceholderText(/what done looks like/)).toHaveValue('');
    expect(
      [...document.querySelectorAll('.nt-chip')].map((c) => [
        c.querySelector('.nt-k')!.textContent,
        c.querySelector('b')!.textContent,
      ]),
    ).toEqual([
      ['Requirement', 'Unsorted'],
      ['Repo', 'acme-h5'],
      ['Type', 'Auto'],
      ['Priority', '—'],
      ['Profile', 'Any free'],
      ['Budget', 'No cap'],
      ['Parent task', '—'],
      ['Tags', '—'],
      ['Permission mode', 'Default (acceptEdits)'],
    ]);
    // no picker is open until a chip is clicked; the old selects and radio cards are gone
    expect(document.querySelector('.pal.pop')).toBeNull();
    expect(document.querySelector('select, md-outlined-select, [role="radio"], md-radio')).toBeNull();
  });

  it('creates a task with an empty title and an empty budget', async () => {
    const calls = stubApi();
    open(skin);
    fireEvent.click(screen.getByText('Create and dispatch'));
    await waitFor(() => expect(created(calls)).toBeTruthy());
    const body = created(calls)!.body;
    expect(body.title).toBe('');
    expect(body.then).toBe('dispatch');
    expect(body.profile).toBe('sonnet'); // Any free: the first tier with a free slot
    expect(body.permission_mode).toBe('acceptEdits');
    expect(body).not.toHaveProperty('budget_usd');
    expect(body.project_id).toBeNull();
    expect(metaOf(calls)).toBeUndefined();
  });

  it('every chip opens its picker, shows the chosen value, and ⌘↵ creates and dispatches with them', async () => {
    const calls = stubApi();
    open(skin);
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Cart totals' } });
    fireEvent.change(screen.getByLabelText('Description'), { target: { value: 'Done: sums match' } });

    pick('project', 'Requirement', /V3 release/);
    expect(value('project')).toBe('ACME-1949 V3 release');
    expect(document.querySelector('.pal.pop')).toBeNull(); // a pick closes the picker
    expect(document.activeElement).toBe(chip('project'));

    pick('repo', 'Repo', /^agent-hub/);
    expect(value('repo')).toBe('agent-hub');
    pick('type', 'Type', /QA \/ testing/);
    expect(value('type')).toBe('QA / testing');
    pick('priority', 'Priority', /High/);
    expect(value('priority')).toBe('High');
    pick('profile', 'Profile', /Codex gpt-6\.3/);
    expect(value('profile')).toBe('Codex gpt-6.3');

    fireEvent.click(chip('budget'));
    const budget = within(screen.getByRole('dialog', { name: 'Budget cap ($)' })).getByRole('textbox');
    fireEvent.change(budget, { target: { value: '5' } });
    fireEvent.keyDown(budget, { key: 'Enter' });
    expect(screen.queryByRole('dialog', { name: 'Budget cap ($)' })).toBeNull();
    expect(value('budget')).toBe('$5');

    pick('parent', 'Parent task', /Catalog card title shrinks/);
    expect(value('parent')).toMatch(/^HUB-14 Catalog card title/);

    // tags: several picks, the picker stays open until Esc
    pick('tags', 'Tags', /Frontend$/);
    fireEvent.click(
      within(screen.getByRole('dialog', { name: 'Tags' })).getByRole('option', { name: /Design$/ }),
    );
    expect(value('tags')).toBe('Frontend, Design');
    fireEvent.keyDown(screen.getByRole('dialog', { name: 'Tags' }), { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'Tags' })).toBeNull();

    pick('mode', 'Permission mode', /^plan/);
    expect(value('mode')).toBe('plan');

    pressDispatch({ metaKey: true });
    await waitFor(() => expect(metaOf(calls)).toBeTruthy());
    expect(created(calls)!.body).toEqual({
      title: 'Cart totals',
      body: 'Done: sums match',
      then: 'dispatch',
      repo: 'agent-hub',
      category: 'qa',
      profile: 'codex',
      budget_usd: 5,
      permission_mode: 'plan',
      project_id: 'p_ACME-1949',
    });
    expect(metaOf(calls)!.body).toEqual({
      priority: 'high',
      tags: ['t_fe', 't_design'],
      parent_id: 'i_hub14',
    });
  }, 30_000); // nine pickers in one flow: slow when the whole suite runs on a busy machine

  it('Ctrl+Enter dispatches too; Create only keeps the task in To do without run fields', async () => {
    const calls = stubApi();
    const first = open(skin);
    pressDispatch({ ctrlKey: true });
    await waitFor(() => expect(created(calls)?.body.then).toBe('dispatch'));
    first.unmount();
    calls.length = 0;
    open(skin);
    fireEvent.click(screen.getByText('Create only'));
    await waitFor(() => expect(created(calls)).toBeTruthy());
    const body = created(calls)!.body;
    expect(body.then).toBe('todo');
    expect(body).not.toHaveProperty('profile');
    expect(body).not.toHaveProperty('permission_mode');
  });

  it('a budget that is not above $0 is refused on dispatch, as before', async () => {
    const calls = stubApi();
    open(skin);
    fireEvent.click(chip('budget'));
    fireEvent.change(
      within(screen.getByRole('dialog', { name: 'Budget cap ($)' })).getByRole('textbox'),
      { target: { value: '-2' } },
    );
    pressDispatch({ metaKey: true });
    expect(await screen.findByText('Budget must be above $0, or empty')).toBeInTheDocument();
    expect(created(calls)).toBeUndefined();
  });

  it('a new requirement: typed in the picker, or named after "+ New requirement…"', async () => {
    const calls = stubApi();
    open(skin);
    fireEvent.click(chip('project'));
    const pop = screen.getByRole('dialog', { name: 'Requirement' });
    fireEvent.change(within(pop).getByRole('textbox'), { target: { value: 'Cart rework' } });
    fireEvent.click(within(pop).getByRole('option', { name: '+ New requirement "Cart rework"' }));
    expect(value('project')).toBe('Cart rework');
    // the other way: the item opens a one-field popover for the name
    pick('project', 'Requirement', /^\+ New requirement…/);
    const name = within(screen.getByRole('dialog', { name: 'Requirement name' })).getByRole('textbox');
    expect(name).toHaveValue('Cart rework');
    fireEvent.change(name, { target: { value: '' } });
    fireEvent.keyDown(name, { key: 'Enter' });
    fireEvent.click(screen.getByText('Create only'));
    expect(await screen.findByText('Name the new requirement')).toBeInTheDocument();
    expect(created(calls)).toBeUndefined();
    fireEvent.click(chip('project'));
    fireEvent.click(
      within(screen.getByRole('dialog', { name: 'Requirement' })).getByRole('option', {
        name: /^\+ New requirement…/,
      }),
    );
    fireEvent.change(
      within(screen.getByRole('dialog', { name: 'Requirement name' })).getByRole('textbox'),
      { target: { value: 'Checkout' } },
    );
    fireEvent.click(screen.getByText('Create only'));
    await waitFor(() => expect(created(calls)).toBeTruthy());
    expect(calls.find((c) => c.url === '/api/v2/projects')!.body).toEqual({ title: 'Checkout' });
    expect(created(calls)!.body.project_id).toBe('p_new');
  });

  it('without a repo or an agent, ⌘↵ says why and creates nothing', async () => {
    const calls = stubApi();
    open(skin, (b) => {
      b.capabilities = { ...b.capabilities!, dispatch: false };
    });
    pressDispatch({ metaKey: true });
    expect(await screen.findByText("No repo or agent found; can't dispatch")).toBeInTheDocument();
    expect(created(calls)).toBeUndefined();
  });
});
