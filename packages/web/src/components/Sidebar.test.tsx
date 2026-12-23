import { act, fireEvent, render } from '@testing-library/react';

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
  openHandover: vi.fn(),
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
    it(`${skin} sidebar (design S3): switcher + New, search, nav, requirement cards, Last 24 hours, you and Settings`, () => {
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
      // 1-2: the project switcher with New task beside it, then the search box that opens ⌘K
      expect(side.querySelector('.s3-top #spacebtn')).toHaveTextContent('All projects');
      expect(side.querySelector('.s3-top .s3-new')).not.toBeNull();
      fireEvent.click(side.querySelector('.s3-search')!);
      expect(sh.openPalette).toHaveBeenCalled();
      // 3: nav
      const navs = [...side.querySelectorAll('.s3-nav .nav')];
      expect(navs.map((n) => n.querySelector('.n')?.textContent)).toEqual([
        'Today',
        'Board',
        'Needs me',
        'Unsorted',
        'Docs',
        'Usage',
        'Worktree',
      ]);
      expect(navs[0]).toHaveAttribute('href', '/today');
      expect(navs[2]!.querySelector('.c.warn')).toHaveTextContent('3');
      expect(navs[4]).toHaveAttribute('href', '/docs');
      expect(navs[4]!.querySelector('.c')).toHaveTextContent('129');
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
        'Needs you',
      );
      // 5: Last 24 hours: events, the data sources (the fixture's GitHub source is rate limited), 24 bars
      expect(side.querySelector('.actl')).toHaveTextContent('7 events');
      const hst = side.querySelector('.hst')!;
      expect(hst).toHaveClass('warn');
      fireEvent.click(hst);
      const req = pick.mock.calls[0]![0];
      expect(req.groups.map((g: { label: string }) => g.label)).toEqual([
        'Data sources',
        'Agent profiles',
      ]);
      req.onPick('a:opus');
      expect(push).toHaveBeenCalledWith('/settings');
      const bars = [...side.querySelectorAll('.hist i')];
      expect(bars).toHaveLength(24);
      expect(bars.filter((x) => x.classList.contains('on'))).toHaveLength(2);
      expect((bars[3] as HTMLElement).style.height).toBe('40px');
      // 6: you, this machine, the version, Settings
      expect(side.querySelector('.me')).toHaveTextContent(`This machineAgent Hub ${b.version}`);
      expect(side.querySelector('.me .gear')).toHaveAttribute('href', '/settings');
      expect(container.querySelector('.agent, .health, .side-foot')).toBeNull();
    });
  }
  it('a Gemini avatar (Antigravity conversations) shows the Gemini mark and filters its tasks', () => {
    const gb = { ...b, agents: [...b.agents, { profile: 'gemini', label: 'Gemini', running: 1, cap: 0 }] };
    const { container } = render(
      <Wrap skin="board-v2">
        <ShellContext.Provider value={shell(vi.fn())}>
          <FilterBar issues={gb.issues} board={gb} grouping />
        </ShellContext.Provider>
      </Wrap>,
    );
    const av = [...container.querySelectorAll<HTMLButtonElement>('.agents .agav')].pop()!;
    expect(av.title).toBe('Gemini'); // the tooltip names the agent; the avatar itself has no text
    expect(av).toHaveAccessibleName('Only Gemini');
    expect(av.textContent).toBe('');
    expect(av.querySelector('svg.agent-logo')?.getAttribute('data-vendor')).toBe('gemini');
    expect(av.querySelector('svg.agent-logo linearGradient')).not.toBeNull();
    fireEvent.click(av);
    expect(useUrlState.getState().agent).toBe('gemini');
    expect(av).toHaveClass('on'); // the ring
    fireEvent.click(av);
    expect(useUrlState.getState().agent).toBe('');
  });
  it('board-v2 filter row: agent avatars, one Filter menu, Group, one View menu', () => {
    const pick = vi.fn();
    const { container } = render(
      <Wrap skin="board-v2">
        <ShellContext.Provider value={shell(pick)}>
          <FilterBar issues={b.issues} board={b} grouping />
        </ShellContext.Provider>
      </Wrap>,
    );
    // one row: the avatar stack, Filter, Group, View (the old bar had eleven controls on two rows)
    const order = [...container.querySelectorAll('.fctl > *')].map(
      (e) => e.id || e.querySelector('button')?.id || e.className,
    );
    expect(order).toEqual(['agents', 'filterbtn', 'facet-group', 'viewbtn']);
    expect(container.querySelector('.bar, .facet, .bsearch')).toBeNull();
    const avs = [...container.querySelectorAll<HTMLButtonElement>('.agents .agav')];
    expect(avs.map((a) => a.title)).toEqual(['Opus 5.5', 'Sonnet 5.5', 'Codex gpt-6.3']);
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
    expect(container.querySelector('#facet-group')).toHaveTextContent('Group: Requirement');
    // Repo lives in the Filter menu; Group stays a picker of its own
    expect(container.querySelector('#facet-repo')).toBeNull();
    fireEvent.click(container.querySelector('#filterbtn')!);
    fireEvent.click(container.querySelector('#facet-repo')!);
    expect(pick.mock.calls[0]![0].title).toBe('Filter by repo');
    act(() => pick.mock.calls[0]![0].onPick('h5'));
    expect(useUrlState.getState().repo).toBe('h5');
    fireEvent.click(container.querySelector('#facet-group')!);
    act(() => pick.mock.calls[1]![0].onPick('none'));
    expect(useUrlState.getState().lanes).toBe('none');
    expect(container.querySelector('#facet-group')).toHaveTextContent('Group: No grouping');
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
        `All projects${total}`,
        'SHShop27',
        'AGAgent Hub2',
      ]);
      expect(items[0]!.querySelector('svg.spmk')).not.toBeNull(); // All projects is a four-square grid now (2026-12-20)
      expect(items[0]).toHaveClass('on');
      fireEvent.click(items[2]!);
      expect(window.location.search).toBe('?space=HUB');
      expect(container.querySelector('#spacebtn')).toHaveTextContent('Agent Hub');
      const navs = [...container.querySelectorAll('.s3-nav .nav')];
      const today = navs[0]!;
      const board = navs[1]!;
      expect(today).toHaveAttribute('href', '/today?space=HUB');
      expect(board).toHaveAttribute('href', '/?space=HUB');
      expect(board.querySelector('.c')).toHaveTextContent(
        String(spaced.issues.filter((i) => !i.archived && i.space === 'HUB').length),
      );
      expect([...container.querySelectorAll('.reqc .rn')].map((n) => n.textContent)).toEqual([
        'Agent Hub local workspace',
      ]);
    });
  }
});
