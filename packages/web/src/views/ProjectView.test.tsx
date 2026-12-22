import type { Pr } from '@shared/types';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';

import { type PickRequest, type Shell, ShellContext } from '@/components/shell-context';
import { renderUi, stubApi } from '@/features/workspace-tabs/test-utils';
import { CATEGORIES } from '@/lib/hierarchy';
import { useUrlState } from '@/lib/url-state';

import { ProjectView } from './ProjectView';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => '/project',
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('@agent-hub/ui/lib/material', () => ({ useMaterial: (on: boolean) => on }));

const PID = 'p_agent-hub';
const spend = (over: object = {}) => ({
  range: '7d',
  scanning: false,
  by_requirement: [
    { id: PID, title: 'x', key: '', tasks: 1, tokens: 9, cost: 15.2, estimated: true },
  ],
  ...over,
});
const docs = (n: number) => ({
  scan: {},
  types: [],
  total: n,
  groups: [
    {
      project_id: PID,
      docs: Array.from({ length: n }, (_, k) => ({
        id: `f_${k}`,
        title: `Doc ${k}`,
        type: 'spec',
        type_label: 'Specs',
        rel: `docs/${k}.md`,
        date: 1,
        author: { name: 'Opus 5.5', model: 'Opus 5.5', at: null },
      })),
    },
    { project_id: null, docs: [{ id: 'f_other', title: 'Elsewhere' }] },
  ],
});

/** Requirement HUB-R3 with the fixture's tasks, one type each, dates for two types. */
function setup(routes: Record<string, object> = {}) {
  const api = stubApi({
    [`PATCH /api/v2/projects/${PID}`]: { ok: true },
    'GET /api/v2/spend': spend(),
    'GET /api/v2/docs': docs(12),
    ...routes,
  });
  const b = api.board;
  const p = b.projects.find((x) => x.id === PID)!;
  Object.assign(p, {
    theme: 'Frontend',
    rid: 'HUB-R3',
    space: 'HUB',
    body: 'Do it like Jira',
    status: 'running',
    priority: null,
    pinned: true,
    eta: { frontend: '2000-01-01', security: '2001-02-03' },
  });
  b.spaces = [
    { key: 'HUB', name: 'Agent Hub', color: '#6cc3e0', issue_count: 3, waiting: 0, running: 1 },
  ];
  const mine = b.issues.filter((i) => i.project_id === PID);
  const cats = ['frontend', 'pm', 'qa'] as const;
  mine.forEach((i, n) =>
    Object.assign(i, {
      archived: false,
      category: cats[n % 3],
      priority: n ? null : 'high',
      space: 'HUB',
      seq: 10 + n,
      estimate: n + 1,
      docs: [],
      workspaces: i.workspaces.map((w) => ({ ...w, prs: [] })),
    }),
  );
  b.prs = [];
  b.merged_prs = [];
  useUrlState.setState({ id: PID });
  const picks: PickRequest[] = [];
  const shell = {
    openNew: vi.fn(),
    pick: (r: PickRequest) => picks.push(r),
    fixture: false,
  } as unknown as Shell;
  const show = async (skin: 'board-v2' | 'material3' = 'board-v2') => {
    const view = renderUi(
      <ShellContext.Provider value={shell}>
        <ProjectView />
      </ShellContext.Provider>,
      skin,
    );
    return { view, page: await screen.findByTestId('reqpage') };
  };
  const patches = () => api.calls.filter((c) => c.method === 'PATCH').map((c) => c.body);
  return { api, b, p, mine, picks, shell, show, patches };
}
const stats = (page: HTMLElement) =>
  [...page.querySelectorAll('.rqp-stats > *')].map((x) =>
    [...x.children].map((c) => c.textContent).join(' '),
  );

describe('requirement page (design U4)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    useUrlState.setState({ id: '', issue: '', archived: false });
  });

  it.each(['board-v2', 'material3'] as const)(
    'crumb, numbers, bar, subtasks and details (%s)',
    async (skin) => {
      const { mine, show } = setup();
      const { page } = await show(skin);
      expect(page.querySelector('.rtree')).toBeNull();
      expect(page.querySelector('.rcrumb')).toHaveTextContent('Agent Hub / Frontend / HUB-R3');
      expect(page.querySelector('.rdesc')).toHaveTextContent('Do it like Jira');
      const done = mine.filter((i) => i.column === 'done').length;
      const todo = mine.filter((i) => i.column === 'todo').length;
      await waitFor(() =>
        expect(stats(page)).toEqual([
          `${done}/${mine.length} Complete`,
          `${mine.length - done - todo} In progress`,
          '0 PRs merged so far',
          '$15.20est. API billing, last 7 days',
        ]),
      );
      expect(page.querySelector('.rqp-stats a')).toHaveAttribute('href', '/usage');
      expect(page.querySelector('.rbar')).toHaveAttribute(
        'aria-label',
        expect.stringMatching(/^Done \d+ · In progress \d+ · To do \d+ · estimate \d+$/),
      );
      const rows = [...page.querySelectorAll('table.rtab tbody tr')];
      expect(rows).toHaveLength(mine.length);
      const order = CATEGORIES.map((c) => c[1]);
      const shown = rows.map((r) => r.querySelector('.catchip')!.textContent!);
      expect(shown).toEqual([...shown].sort((x, z) => order.indexOf(x) - order.indexOf(z)));
      const side = within(page).getByRole('complementary', { name: 'Requirement details' });
      expect(side.querySelector('.h1st')).toHaveTextContent('In progress');
      expect(side.querySelector('.h1thchip')).toHaveTextContent('Frontend');
      expect(side).toHaveTextContent('from subtasks'); // the priority is its highest task's
      expect(side).toHaveTextContent(/Pinned\s*Yes Unpin/);
      expect(side).toHaveTextContent('2001-02-03'); // the later of the two dates
    },
  );

  it('a row opens its task; the ID does too; the chips keep their own click', async () => {
    const { show, picks } = setup();
    const { page } = await show();
    const row = page.querySelector<HTMLElement>('tr[data-issue-row]')!;
    fireEvent.click(row.querySelector('.stchip')!);
    expect(picks.at(-1)!.title).toBe('Column');
    expect(useUrlState.getState().issue).toBe('');
    fireEvent.click(row.querySelector('.h1ct')!);
    expect(useUrlState.getState().issue).toBe(row.dataset.issueRow);
    act(() => useUrlState.setState({ issue: '' }));
    fireEvent.click(row.querySelector('a.h1k')!);
    expect(useUrlState.getState().issue).toBe(row.dataset.issueRow);
  });

  it('planned date: no date field until the click; a picked day saves at once, Esc keeps the old one', async () => {
    const { show, patches } = setup();
    const { page } = await show();
    expect(page.querySelector('input[type=date]')).toBeNull();
    const cell = () => {
      const chip = [...page.querySelectorAll('.rtab .catchip')].find(
        (x) => x.textContent === 'Frontend',
      )!;
      return chip.closest('tr')!.querySelector<HTMLElement>('.rqp-dt')!;
    };
    expect(cell().querySelector('button')).toHaveClass('over');
    fireEvent.click(cell().querySelector('button')!);
    const field = () => cell().querySelector('input')!;
    expect(field()).toHaveFocus();
    const typing = field();
    fireEvent.keyDown(typing, { key: '3' });
    fireEvent.change(typing, { target: { value: '2030-01-01' } });
    fireEvent.keyDown(typing, { key: 'Escape' });
    fireEvent.blur(typing); // browsers blur a field that is taken away
    expect(cell().querySelector('button')).toHaveFocus();
    expect(patches()).toEqual([]);
    fireEvent.click(cell().querySelector('button')!);
    fireEvent.change(field(), { target: { value: '2026-12-24' } });
    expect(page.querySelector('input[type=date]')).toBeNull();
    await waitFor(() =>
      expect(patches()).toEqual([{ eta: { frontend: '2026-12-24', security: '2001-02-03' } }]),
    );
    expect(useUrlState.getState().issue).toBe(''); // the cell is not the row's click
  });

  it('planned date typed by hand: saves on Enter, not on every key; clearing sends null', async () => {
    const { show, patches } = setup();
    const { page } = await show();
    fireEvent.click(within(page).getByRole('button', { name: 'Change' }));
    const edit = () => page.querySelectorAll<HTMLElement>('.rqp-etas .rqp-date');
    fireEvent.click([...edit()].at(-1)!); // Security: a type with no task of its own
    const field = () => page.querySelector<HTMLInputElement>('.rqp-etas input')!;
    fireEvent.keyDown(field(), { key: '2' });
    fireEvent.change(field(), { target: { value: '0002-02-03' } });
    expect(patches()).toEqual([]);
    fireEvent.change(field(), { target: { value: '2027-02-03' } });
    expect(patches()).toEqual([]);
    fireEvent.keyDown(field(), { key: 'Enter' });
    await waitFor(() =>
      expect(patches()).toEqual([{ eta: { frontend: '2000-01-01', security: '2027-02-03' } }]),
    );
    fireEvent.click([...edit()].find((x) => x.classList.contains('over'))!); // Frontend, 2000-01-01
    fireEvent.change(field(), { target: { value: '' } });
    await waitFor(() => expect(patches()).toHaveLength(2));
    expect(patches()[1]).toEqual({ eta: { frontend: null, security: '2001-02-03' } });
  });

  it('spend: a dash while the first scan runs and when the hub does not answer, $0.00 when it cost nothing', async () => {
    const first = setup({ 'GET /api/v2/spend': spend({ scanning: true, by_requirement: [] }) });
    const one = await first.show();
    await waitFor(() =>
      expect(one.page.querySelector('.rqp-stats a')).toHaveAttribute(
        'title',
        'Counting usage for the first time…',
      ),
    );
    expect(stats(one.page)[3]).toBe('— API billing, last 7 days');
    one.view.unmount();
    const none = setup({ 'GET /api/v2/spend': spend({ by_requirement: [] }) });
    const two = await none.show();
    await waitFor(() => expect(stats(two.page)[3]).toBe('$0.00 API billing, last 7 days'));
  });

  it('PRs: merged ones counted once, open first, ten rows then "N more"; docs open the docs page', async () => {
    const { b, mine, show } = setup();
    const pr = (n: number, state: Pr['state']) =>
      ({
        url: `https://github.com/acme/web/pull/${n}`,
        repo: 'web',
        number: n,
        title: `Change ${n}`,
        state,
        draft: false,
        ci: {},
        review: '',
        merge_state: '',
        branch: '',
        updated_at: new Date(Date.UTC(2026, 0, n)).toISOString(),
      }) as Pr;
    const merged = Array.from({ length: 28 }, (_, k) => pr(k + 1, 'MERGED'));
    mine[0]!.workspaces = [{ ...mine[0]!.workspaces[0]!, prs: [...merged, pr(29, 'CLOSED')] }];
    mine[1]!.archived = true;
    const owner = { title: '', model: '', native_id: '' };
    b.prs = [{ ...pr(30, 'OPEN'), issue_id: mine[0]!.id, owner }];
    b.merged_prs = [
      { ...merged[0]!, issue_id: mine[0]!.id, owner },
      { ...pr(31, 'MERGED'), issue_id: mine[1]!.id, owner }, // an archived task's
      { ...pr(32, 'MERGED'), issue_id: 'i_elsewhere', owner },
    ];
    const { page } = await show();
    expect(stats(page)[2]).toBe('29 PRs merged so far');
    fireEvent.click(within(page).getByRole('tab', { name: 'PRs 31' }));
    const rows = () => [...page.querySelectorAll('.td-row')];
    expect(rows()).toHaveLength(10);
    expect(rows()[0]).toHaveTextContent('Needs review');
    expect(rows()[0]).toHaveTextContent('#30 · Change 30');
    fireEvent.click(within(page).getByRole('button', { name: '21 more' }));
    expect(rows()).toHaveLength(31);
    expect(rows().filter((r) => r.textContent!.startsWith('Closed'))).toHaveLength(1);
    fireEvent.click(await within(page).findByRole('tab', { name: 'Docs 12' }));
    expect(rows()).toHaveLength(10);
    expect(rows()[0]!.querySelector('a.td-t')).toHaveAttribute('href', '/docs?doc=f_0');
    expect(rows()[0]!.querySelector('.td-m')).toHaveTextContent('Opus 5.5 · ');
  });

  it('the ⋯ menu renames by hand, unpins and archives; + Subtask asks for a type', async () => {
    const { show, picks, patches, shell } = setup();
    const { page } = await show();
    fireEvent.click(within(page).getByRole('button', { name: 'More actions' }));
    const menu = picks.at(-1)!;
    expect(menu.groups[0]!.items.map((x) => x.label)).toEqual([
      'Rename',
      'Rename with AI',
      'Unpin',
      'Archive',
    ]);
    const choose = (value: string) => act(() => menu.onPick(value, { value, label: '' }));
    choose('pin');
    await waitFor(() => expect(patches()).toEqual([{ pinned: false }]));
    choose('archive');
    await waitFor(() => expect(patches()).toHaveLength(2));
    expect(patches()[1]).toEqual({ archived: true });
    choose('rename');
    expect(within(page).getByRole('textbox', { name: 'Requirement name' })).toBeInTheDocument();
    fireEvent.click(within(page).getByRole('button', { name: '+ Subtask' }));
    act(() => picks.at(-1)!.onPick('qa', { value: 'qa', label: '' }));
    expect(shell.openNew).toHaveBeenCalledWith({ project_id: PID, category: 'qa' });
  });

  it('description: opening one taken from a task and leaving saves nothing; an edit saves', async () => {
    const { p, mine, show, patches } = setup();
    p.body = '';
    for (const i of mine) Object.assign(i, { claims: [], body: 'What the task says' });
    const { page } = await show();
    const open = () =>
      fireEvent.click(within(page).getByRole('button', { name: 'What the task says' }));
    const field = () => within(page).getByRole('textbox', { name: 'Requirement description' });
    open();
    expect(field()).toHaveValue('What the task says');
    fireEvent.blur(field());
    open();
    fireEvent.change(field(), { target: { value: 'Mine' } });
    fireEvent.blur(field());
    await waitFor(() => expect(patches()).toEqual([{ body: 'Mine' }]));
  });

  it('not found; no tasks, theme, dates or description', async () => {
    const { b, show } = setup();
    useUrlState.setState({ id: 'p_nope' });
    const r = renderUi(<ProjectView />);
    expect(await screen.findByText('Requirement not found')).toBeInTheDocument();
    r.unmount();
    b.projects.push({
      ...b.projects[0]!,
      id: 'p_empty',
      key: '',
      title: 'Empty requirement',
      rid: 'HUB-R9',
      docs: [],
      space: 'HUB',
      theme: null,
      body: '',
      eta: {},
      pinned: false,
      priority: null,
      status: 'todo',
    });
    useUrlState.setState({ id: 'p_empty' });
    const { page } = await show();
    expect(page.querySelector('.rcrumb')).toHaveTextContent('Agent Hub / HUB-R9');
    expect(page.querySelector('table.rtab .h1empty')).toHaveTextContent('No subtasks yet');
    expect(stats(page).slice(0, 3)).toEqual([
      '0/0 Complete',
      '0 In progress',
      '0 PRs merged so far',
    ]);
    expect(page.querySelector('.rdesc')).toHaveTextContent('Add a description…');
    const side = within(page).getByRole('complementary');
    expect(side).toHaveTextContent('Set theme');
    expect(side).toHaveTextContent(/Planned finish\s*—\s*Set/);
  });
});
