import { CATEGORIES } from '@/lib/hierarchy';
import { IssueCard } from '@/views/IssueCard';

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
});
