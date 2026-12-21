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

/** The fixture board turned into the artboard's sample: requirement HUB-R3 (theme 前端) with five tasks by category. */
function h1Board() {
  const api = stubApi({ 'PATCH /api/v2/issues/i_hub14/meta': { ok: true, changed: ['category'] } });
  const b = api.board;
  const p = b.projects.find((x) => x.id === 'p_agent-hub')!;
  Object.assign(p, {
    theme: '前端',
    rid: 'HUB-R3',
    space: 'HUB',
    body: '照 Jira 做',
    status: 'running',
    priority: 'medium',
    eta: { security: '2000-01-01' },
  });
  const other = b.projects.find((x) => x.id === 'p_ACME-1924')!;
  Object.assign(other, { theme: '协作', space: 'HUB' });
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
      expect(first).toHaveAttribute('aria-label', '类型：产品 PM（由 agent 选）');
    },
  );

  it('requirement page: loading, then the tree, crumb, child table by category, bar, estimate sum and details', async () => {
    const { b, mine } = h1Board();
    useUrlState.setState({ id: 'p_agent-hub' });
    renderUi(<ProjectView />);
    expect(screen.getByText('加载中…')).toBeInTheDocument();
    const page = await screen.findByTestId('reqpage');
    const tree = within(page).getByRole('navigation', { name: '主题和需求' });
    expect(tree).toHaveTextContent('Agent Hub 的主题和需求');
    expect(within(tree).getByRole('link', { current: 'page' })).toHaveTextContent(
      'Agent Hub 本地工作台',
    );
    expect(within(tree).getByRole('group', { name: '协作' })).toHaveTextContent('Welcome 与悬停卡');
    expect(page.querySelector('.rcrumb')).toHaveTextContent('Agent Hub / 前端（主题） / HUB-R3');
    expect(page.querySelector('.rdesc')).toHaveTextContent('照 Jira 做');
    const rows = [...page.querySelectorAll('table.rtab tbody tr')];
    expect(rows).toHaveLength(mine.filter((i) => !i.archived).length);
    // Jira's order: PM, 设计, 数据, 后端, 前端, 测试 …
    const order = CATEGORIES.map((c) => c[1]);
    const shown = rows.map((r) => r.querySelector('.catchip')!.textContent!);
    expect(shown).toEqual([...shown].sort((a, z) => order.indexOf(a) - order.indexOf(z)));
    expect(rows.length).toBeGreaterThanOrEqual(2);
    expect(rows[0]!.querySelector('a.h1k')).toHaveTextContent(/^HUB-1\d$/);
    const done = mine.filter((i) => !i.archived && i.column === 'done').length;
    expect(page.querySelector('.rsec .h1r')).toHaveTextContent(
      `${Math.round((done * 100) / rows.length)}% 完成 · 估算 ${mine.filter((i) => !i.archived).reduce((n, i) => n + (i.estimate ?? 0), 0)}`,
    );
    expect(page.querySelector('.rbar')).toHaveAttribute(
      'aria-label',
      expect.stringMatching(/^完成 \d+ · 进行中 \d+ · 待办 \d+$/),
    );
    const side = within(page).getByRole('complementary', { name: '需求详情' });
    expect(side.querySelector('.h1st')).toHaveTextContent('进行中');
    expect(side.querySelector('.h1thchip')).toHaveTextContent('前端');
    expect(side).toHaveTextContent('Agent Hub（HUB）');
    expect(side).toHaveTextContent('你 · 本机');
    expect(side.querySelector('.h1eta.h1over')).toHaveTextContent('已逾期');
    // the ID opens the task panel next to the page
    fireEvent.click(rows[0]!.querySelector('a.h1k')!);
    expect(useUrlState.getState().issue).toBe(rows[0]!.getAttribute('data-issue-row'));
    expect(b).toBeTruthy();
  });

  it.each(['board-v2', 'material3'] as const)(
    "task panel (%s): 类型 / 优先级 / 标签 say 由 agent 选, the user's own pick says nothing",
    (skin) => {
      const { b, mine } = h1Board();
      const i = mine[1]!;
      Object.assign(i, { priority: 'high', priority_source: 'agent', tags: [], tags_source: null });
      const { container } = renderUi(<PanelRows board={b} issue={i} />, skin);
      const row = (label: string) =>
        [...container.querySelectorAll('.row')].find(
          (r) => r.firstElementChild?.textContent === label,
        )!;
      expect(row('类型').querySelector('.catchip')).toHaveTextContent('PM');
      expect(row('类型').querySelector('.bytag')).toHaveTextContent('由 agent 选');
      expect(row('优先级').querySelector('.bytag')).toHaveTextContent('由 agent 选');
      expect(row('标签').querySelector('.bytag')).toBeNull();
      expect(row('估算')).toHaveTextContent('2 点');
      const r2 = renderUi(<PanelRows board={b} issue={mine[0]!} />, skin);
      const typeRow = [...r2.container.querySelectorAll('.row')].find(
        (r) => r.firstElementChild?.textContent === '类型',
      )!;
      expect(typeRow.querySelector('.bytag')).toBeNull(); // category_source user
    },
  );

  it('requirement page: not found, and an empty requirement says how to add tasks', async () => {
    const { b } = h1Board();
    useUrlState.setState({ id: 'p_nope' });
    const r = renderUi(<ProjectView />);
    expect(await screen.findByText('找不到这个需求')).toBeInTheDocument();
    r.unmount();
    b.projects.push({ ...b.projects[0]!, id: 'p_empty', title: '空需求', rid: 'HUB-R9', docs: [] });
    useUrlState.setState({ id: 'p_empty' });
    renderUi(<ProjectView />);
    const page = await screen.findByTestId('reqpage');
    expect(page.querySelector('table.rtab .h1empty')).toHaveTextContent('还没有子任务');
    expect(page.querySelector('.rsec .h1r')).toHaveTextContent('0% 完成');
  });
});
