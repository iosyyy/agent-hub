import { fireEvent, render } from '@testing-library/react';

import { type Shell, ShellContext } from '@/components/shell-context';
import { fixtureBoard } from '@/lib/api';
import { useUrlState } from '@/lib/url-state';
import { Wrap } from '@/test-utils';
import { FilterBar } from '@/views/BoardParts';

import { Sidebar } from './Sidebar';

vi.mock('@agent-hub/ui/lib/material', () => ({ useMaterial: (on: boolean) => on }));
const push = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ push }), usePathname: () => '/' }));

const b = { ...fixtureBoard(), docs_count: 129 };
const shell = (pick: Shell['pick']): Shell => ({
  openNew: vi.fn(),
  openProject: vi.fn(),
  openPalette: vi.fn(),
  openHelp: vi.fn(),
  openDispatch: vi.fn(),
  openDoc: vi.fn(),
  pick,
  fixture: false,
});

describe('board design B chrome', () => {
  beforeEach(() => {
    window.history.replaceState(null, '', '/');
    useUrlState.getState().syncFromUrl();
  });

  for (const skin of ['board-v2', 'material3'] as const) {
    it(`${skin} sidebar (design S3): switcher + 新建, search, nav, requirement cards, 近 24 小时, you and 设置`, () => {
      const pick = vi.fn();
      const sh = shell(pick);
      const activity = Array.from({ length: 24 }, (_, h) => (h === 3 ? 5 : h === 12 ? 2 : 0));
      const { container } = render(
        <Wrap skin={skin}>
          <ShellContext.Provider value={sh}>
            <Sidebar
              board={{ ...b, activity_24h: activity, events_24h: 7 }}
              onNew={() => {}}
              onNewProject={() => {}}
            />
          </ShellContext.Provider>
        </Wrap>,
      );
      const side = container.querySelector('.side.s3')!;
      // 1-2: the project switcher with 新建任务 beside it, then the search box that opens ⌘K
      expect(side.querySelector('.s3-top #spacebtn')).toHaveTextContent('全部项目');
      expect(side.querySelector('.s3-top .s3-new')).not.toBeNull();
      fireEvent.click(side.querySelector('.s3-search')!);
      expect(sh.openPalette).toHaveBeenCalled();
      // 3: nav
      const navs = [...side.querySelectorAll('.s3-nav .nav')];
      expect(navs.map((n) => n.querySelector('.n')?.textContent)).toEqual([
        '看板',
        '等我处理',
        '未归类',
        '文档',
        'Worktree',
      ]);
      expect(navs[1]!.querySelector('.c.warn')).toHaveTextContent('3');
      expect(navs[3]).toHaveAttribute('href', '/docs');
      expect(navs[3]!.querySelector('.c')).toHaveTextContent('129');
      // 4: requirement cards, pinned first: title, done/total, agent logos, state, progress bar
      const cards = [...side.querySelectorAll('.s3-reqs .reqc')];
      expect(cards.length).toBeGreaterThan(0);
      expect(cards.length).toBeLessThanOrEqual(5);
      for (const c of cards) {
        expect(c.querySelector('.rc')?.textContent).toMatch(/^\d+\/\d+$/);
        expect(c.querySelector('.rs')?.textContent).toBeTruthy();
        expect(c.querySelector('.rb i')).not.toBeNull();
        expect(c.getAttribute('href')).toMatch(/^\/project\?id=/);
      }
      expect(
        side.querySelector(
          '.reqc .ral svg.agent-logo[data-vendor="claude"], .reqc .ral svg.agent-logo[data-vendor="openai"]',
        ),
      ).not.toBeNull();
      expect(side.querySelector('.reqc img')).toBeNull();
      expect([...side.querySelectorAll('.reqc .rs.warn')].map((x) => x.textContent)).toContain(
        '等你处理',
      );
      // 5: 近 24 小时: events, the data sources (the fixture's GitHub source is rate limited), 24 bars
      expect(side.querySelector('.actl')).toHaveTextContent('7 次事件');
      const hst = side.querySelector('.hst')!;
      expect(hst).toHaveClass('warn');
      fireEvent.click(hst);
      const req = pick.mock.calls[0]![0];
      expect(req.groups.map((g: { label: string }) => g.label)).toEqual([
        '数据源',
        'Agent 档位（点一下去设置）',
      ]);
      req.onPick('a:opus');
      expect(push).toHaveBeenCalledWith('/settings');
      const bars = [...side.querySelectorAll('.hist i')];
      expect(bars).toHaveLength(24);
      expect(bars.filter((x) => x.classList.contains('on'))).toHaveLength(2);
      expect((bars[3] as HTMLElement).style.height).toBe('40px');
      // 6: you, this machine, the version, 设置
      expect(side.querySelector('.me')).toHaveTextContent(`本机Agent Hub ${b.version}`);
      expect(side.querySelector('.me .gear')).toHaveAttribute('href', '/settings');
      expect(container.querySelector('.agent, .health, .side-foot')).toBeNull();
    });
  }
  it('board-v2 filter bar: agent avatars filter by tier; 仓库 and 分组 are pickers', () => {
    const pick = vi.fn();
    const { container } = render(
      <Wrap skin="board-v2">
        <ShellContext.Provider value={shell(pick)}>
          <FilterBar issues={b.issues} board={b} grouping />
        </ShellContext.Provider>
      </Wrap>,
    );
    const order = [...container.querySelectorAll('.bar > *')].map((e) => e.className || e.tagName);
    expect(order).toEqual([
      'bsearch-w',
      'agents',
      'facet',
      'facet',
      'facet',
      'facet on',
      'grow',
      'facet',
      'facet',
    ]);
    const avs = [...container.querySelectorAll<HTMLButtonElement>('.agents .agav')];
    expect(avs.map((a) => a.textContent)).toEqual(['Opus', 'Sonnet', 'Codex']);
    expect(avs.map((a) => a.querySelector('svg.agent-logo')?.getAttribute('data-vendor'))).toEqual([
      'claude',
      'claude',
      'openai',
    ]);
    fireEvent.click(avs[2]!);
    expect(useUrlState.getState().agent).toBe('codex');
    expect(window.location.search).toBe('?agent=codex');
    fireEvent.click(container.querySelectorAll<HTMLButtonElement>('.agents .agav')[2]!);
    expect(useUrlState.getState().agent).toBe('');
    expect(container.querySelector('#facet-group')).toHaveTextContent('分组：需求 ▾');
    expect(container.querySelector('#facet-group')).toHaveClass('on');
    fireEvent.click(container.querySelector('#facet-repo')!);
    expect(pick.mock.calls[0]![0].title).toBe('按仓库筛选');
    pick.mock.calls[0]![0].onPick('h5');
    expect(useUrlState.getState().repo).toBe('h5');
    fireEvent.click(container.querySelector('#facet-group')!);
    pick.mock.calls[1]![0].onPick('none');
    expect(useUrlState.getState().lanes).toBe('none');
  });
});

describe('project switcher (P2)', () => {
  const spaced = {
    ...b,
    spaces: [
      { key: 'SHOP', name: 'Shop', color: '#4c9aff', issue_count: 7, waiting: 2, running: 1 },
      { key: 'HUB', name: 'Agent Hub', color: '#6cc3e0', issue_count: 2, waiting: 0, running: 1 },
    ],
    issues: b.issues.map((i) => ({ ...i, space: i.key?.startsWith('HUB') ? 'HUB' : 'SHOP' })),
    projects: b.projects.map((p) => ({ ...p, space: p.id === 'p_agent-hub' ? 'HUB' : 'SHOP' })),
  };
  beforeEach(() => {
    window.history.replaceState(null, '', '/');
    useUrlState.getState().syncFromUrl();
  });

  for (const skin of ['board-v2', 'material3'] as const) {
    it(`${skin}: picking a space sets ?space= and scopes the counts, links and requirement cards`, () => {
      const { container } = render(
        <Wrap skin={skin}>
          <Sidebar board={spaced} onNew={() => {}} onNewProject={() => {}} />
        </Wrap>,
      );
      fireEvent.click(container.querySelector('#spacebtn')!);
      const items = [
        ...container.querySelectorAll(
          skin === 'material3' ? 'md-menu.spmenu md-menu-item' : '.menu.spmenu .it',
        ),
      ];
      const total = spaced.issues.filter((i) => !i.archived).length;
      expect(items.map((x) => x.textContent)).toEqual([
        `全部项目${total}`,
        'SHShop27',
        'AGAgent Hub2',
      ]);
      expect(items[0]!.querySelector('svg.spmk')).not.toBeNull(); // 全部项目 is a four-square grid now (2026-12-20)
      expect(items[0]).toHaveClass('on');
      fireEvent.click(items[2]!);
      expect(window.location.search).toBe('?space=HUB');
      expect(container.querySelector('#spacebtn')).toHaveTextContent('Agent Hub');
      const board = container.querySelector('.s3-nav .nav')!;
      expect(board).toHaveAttribute('href', '/?space=HUB');
      expect(board.querySelector('.c')).toHaveTextContent(
        String(spaced.issues.filter((i) => !i.archived && i.space === 'HUB').length),
      );
      expect([...container.querySelectorAll('.reqc .rn')].map((n) => n.textContent)).toEqual([
        'Agent Hub 本地工作台',
      ]);
    });
  }
});
