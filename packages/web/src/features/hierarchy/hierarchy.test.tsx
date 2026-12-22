import { fireEvent, screen, within } from '@testing-library/react';

import { CATEGORIES } from '@/lib/hierarchy';
import { useUrlState } from '@/lib/url-state';
import { IssueCard } from '@/views/IssueCard';
import { ProjectView } from '@/views/ProjectView';

import { PanelRows } from '../panel/PanelParts';
import { renderUi, stubApi } from '../workspace-tabs/test-utils';
import { CategoryIcon } from './bits';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => '/project',
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('@agent-hub/ui/lib/material', () => ({ useMaterial: (on: boolean) => on }));

/** The fixture board turned into the artboard's sample: requirement HUB-R3 (theme Frontend) with five tasks by category. */
function h1Board() {
  const api = stubApi({ 'PATCH /api/v2/issues/i_hub14/meta': { ok: true, changed: ['category'] } });
  const b = api.board;
  const p = b.projects.find((x) => x.id === 'p_agent-hub')!;
  Object.assign(p, {
    theme: 'Frontend',
    rid: 'HUB-R3',
    space: 'HUB',
    body: 'Do it like Jira',
    status: 'running',
    priority: 'medium',
    eta: { security: '2000-01-01' },
  });
  const other = b.projects.find((x) => x.id === 'p_ACME-1924')!;
  Object.assign(other, { theme: 'Collaboration', space: 'HUB' });
  b.spaces = [
    { key: 'HUB', name: 'Agent Hub', color: '#6cc3e0', issue_count: 3, waiting: 0, running: 1 },
  ];
  const mine = b.issues.filter((i) => i.project_id === 'p_agent-hub');
  for (const i of mine) i.archived = false;
  const cats = ['frontend', 'pm', 'qa'] as const;
  mine.forEach((i, n) =>
    Object.assign(i, {
      category: cats[n % 3],
      category_source: n ? 'agent' : 'user',
      space: 'HUB',
      seq: 10 + n,
      estimate: n + 1,
    }),
  );
  return { api, b, p, mine };
}

describe('design H1', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    useUrlState.setState({ id: '', issue: '' });
  });

  it.each(['board-v2', 'material3'] as const)(
    'category icons: thirteen distinct glyphs in %s',
    (skin) => {
      const { container } = renderUi(
        <div>
          {CATEGORIES.map(([c]) => (
            <CategoryIcon key={c} cat={c} />
          ))}
        </div>,
        skin,
      );
      const icons = [...container.querySelectorAll('svg.catic')];
      expect(icons.map((x) => x.getAttribute('data-cat'))).toEqual(CATEGORIES.map((c) => c[0]));
      expect(icons.every((x) => x.querySelector('rect.catbg'))).toBe(true);
      expect(new Set(icons.map((x) => x.innerHTML.replace(/<title>.*<\/title>/, ''))).size).toBe(
        13,
      );
    },
  );

  it.each(['board-v2', 'material3'] as const)(
    'the card shows the category icon with where it came from (%s)',
    async (skin) => {
      const { b, mine } = h1Board();
      const { container } = renderUi(
        <IssueCard board={b} issue={mine[1]!} selected={false} onOpen={() => {}} />,
        skin,
      );
      const first = container.querySelector('.meta')!.firstElementChild!;
      expect(first).toHaveClass('catic');
      expect(first).toHaveAttribute('data-cat', 'pm');
      expect(first).toHaveAttribute('aria-label', 'Type: Product (chosen by the agent)');
    },
  );

  it('requirement page: loading, then the tree, crumb, child table by category, bar, estimate sum and details', async () => {
    const { b, mine } = h1Board();
    useUrlState.setState({ id: 'p_agent-hub' });
    renderUi(<ProjectView />);
    expect(screen.getByText('Loading…')).toBeInTheDocument();
    const page = await screen.findByTestId('reqpage');
    const tree = within(page).getByRole('navigation', { name: 'Themes and requirements' });
    expect(tree).toHaveTextContent('Agent Hub — themes and requirements');
    expect(within(tree).getByRole('link', { current: 'page' })).toHaveTextContent(
      'Agent Hub local workspace',
    );
    expect(within(tree).getByRole('group', { name: 'Collaboration' })).toHaveTextContent('Welcome and hover card');
    expect(page.querySelector('.rcrumb')).toHaveTextContent('Agent Hub / Frontend (theme) / HUB-R3');
    expect(page.querySelector('.rdesc')).toHaveTextContent('Do it like Jira');
    const rows = [...page.querySelectorAll('table.rtab tbody tr')];
    expect(rows).toHaveLength(mine.filter((i) => !i.archived).length);
    // Jira's order: PM, Design, Data, Backend, Frontend, QA …
    const order = CATEGORIES.map((c) => c[1]);
    const shown = rows.map((r) => r.querySelector('.catchip')!.textContent!);
    expect(shown).toEqual([...shown].sort((a, z) => order.indexOf(a) - order.indexOf(z)));
    expect(rows.length).toBeGreaterThanOrEqual(2);
    expect(rows[0]!.querySelector('a.h1k')).toHaveTextContent(/^HUB-1\d$/);
    const done = mine.filter((i) => !i.archived && i.column === 'done').length;
    expect(page.querySelector('.rsec .h1r')).toHaveTextContent(
      `${Math.round((done * 100) / rows.length)}% done · estimate ${mine.filter((i) => !i.archived).reduce((n, i) => n + (i.estimate ?? 0), 0)}`,
    );
    expect(page.querySelector('.rbar')).toHaveAttribute(
      'aria-label',
      expect.stringMatching(/^Done \d+ · In progress \d+ · To do \d+$/),
    );
    const side = within(page).getByRole('complementary', { name: 'Requirement details' });
    expect(side.querySelector('.h1st')).toHaveTextContent('In progress');
    expect(side.querySelector('.h1thchip')).toHaveTextContent('Frontend');
    expect(side).toHaveTextContent('Agent Hub (HUB)');
    expect(side).toHaveTextContent('You · this machine');
    expect(side.querySelector('.h1eta.h1over')).toHaveTextContent('Overdue');
    // the ID opens the task panel next to the page
    fireEvent.click(rows[0]!.querySelector('a.h1k')!);
    expect(useUrlState.getState().issue).toBe(rows[0]!.getAttribute('data-issue-row'));
    expect(b).toBeTruthy();
  });

  it.each(['board-v2', 'material3'] as const)(
    "task panel (%s): Type / Priority set by the agent carry one ✦, the user's own pick carries nothing",
    (skin) => {
      localStorage.setItem('agent-hub.panel-more', '1'); // Estimate sits under More
      const { b, mine } = h1Board();
      const i = mine[1]!;
      Object.assign(i, { priority: 'high', priority_source: 'agent', tags: [], tags_source: null });
      const { container } = renderUi(<PanelRows board={b} issue={i} />, skin);
      const row = (label: string) =>
        [...container.querySelectorAll('.row')].find(
          (r) => r.firstElementChild?.textContent === label,
        )!;
      expect(row('Type').querySelector('.catchip')).toHaveTextContent('PM');
      const mark = row('Type').querySelector('.byagent')!;
      expect(mark).toHaveTextContent('✦');
      expect(mark).toHaveAttribute('title', 'Set by the agent; your change locks it');
      expect(row('Type')).not.toHaveTextContent('chosen by the agent');
      expect(row('Priority').querySelectorAll('.byagent')).toHaveLength(1);
      expect(row('Tags').querySelector('.byagent')).toBeNull();
      expect(row('Estimate')).toHaveTextContent('2 pts');
      const r2 = renderUi(<PanelRows board={b} issue={mine[0]!} />, skin);
      const typeRow = [...r2.container.querySelectorAll('.row')].find(
        (r) => r.firstElementChild?.textContent === 'Type',
      )!;
      expect(typeRow.querySelector('.byagent')).toBeNull(); // category_source user
      expect(typeRow.querySelector('.bytag')).toBeNull();
      localStorage.removeItem('agent-hub.panel-more');
    },
  );

  it('requirement page: not found, and an empty requirement says how to add tasks', async () => {
    const { b } = h1Board();
    useUrlState.setState({ id: 'p_nope' });
    const r = renderUi(<ProjectView />);
    expect(await screen.findByText('Requirement not found')).toBeInTheDocument();
    r.unmount();
    b.projects.push({ ...b.projects[0]!, id: 'p_empty', title: 'Empty requirement', rid: 'HUB-R9', docs: [] });
    useUrlState.setState({ id: 'p_empty' });
    renderUi(<ProjectView />);
    const page = await screen.findByTestId('reqpage');
    expect(page.querySelector('table.rtab .h1empty')).toHaveTextContent('No subtasks yet');
    expect(page.querySelector('.rsec .h1r')).toHaveTextContent('0% done');
  });
});
