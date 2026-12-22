import type { BoardPr } from '@shared/types';
import { fireEvent, screen, within } from '@testing-library/react';

import { renderUi, stubApi } from '../workspace-tabs/test-utils';
import { PrsView } from './PrsView';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => '/prs',
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('@agent-hub/ui/lib/material', () => ({ useMaterial: (on: boolean) => on }));

const sect = (c: HTMLElement, id: string) => c.querySelector<HTMLElement>(`[data-sect="${id}"]`);

/** The fixture's three open PRs plus a running, a draft and an approved one, and four merged ones. */
function setup() {
  const api = stubApi({});
  const b = api.board;
  const iso = (ago: number) => new Date((b.now - ago) * 1000).toISOString();
  const base = b.prs[0]!;
  const mk = (n: number, x: Partial<BoardPr>): BoardPr => ({
    ...base,
    url: `https://github.com/example/agent-hub/pull/${n}`,
    repo: 'example/agent-hub',
    number: n,
    title: `PR ${n}`,
    issue_id: 'i_hub12',
    ci: { pass: 9 },
    review: '',
    updated_at: iso(60),
    ...x,
  });
  const red = b.prs.find((p) => (p.ci as { fail?: number }).fail)!;
  red.ci = { ...red.ci, failed: ['lint'], log_url: 'https://github.com/acme/acme-backend/actions/runs/1' };
  b.prs.push(
    mk(8, { ci: { pass: 7, pending: 2 }, updated_at: iso(720) }),
    mk(31, { draft: true, ci: {}, updated_at: iso(3600) }),
    mk(4, { review: 'APPROVED', merge_state: 'CLEAN', updated_at: iso(7200) }),
  );
  b.merged_prs = [1, 2, 3, 4].map((n) =>
    mk(100 + n, { state: 'MERGED', merged_at: iso(n * 3600), title: `Merged ${n}` }),
  );
  return api;
}

describe('PRs & CI', () => {
  afterEach(() => vi.unstubAllGlobals());

  for (const skin of ['board-v2', 'material3'] as const) {
    it(`three sections; a row is a state word, "repo #n · title", the task ID with the checks, one action · ${skin}`, async () => {
      const api = setup();
      const { container } = renderUi(<PrsView />, skin);
      await screen.findByText(/Needs you · 3/);
      expect([...container.querySelectorAll('.td-h')].map((h) => h.textContent)).toEqual([
        'Needs you · 3',
        'Still open · 3',
        'Merged in the last 7 days · 4',
      ]);
      expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('PRs & CI');
      // no breadcrumb, no count tag: the tabs carry the page's name
      expect(container.querySelector('.crumb')).toBeNull();

      // Needs you: the failed one first, with the failed check's name and "View log"
      const needs = [...sect(container, 'needs')!.querySelectorAll('.td-row')];
      expect(needs.map((r) => r.querySelector('.td-st')!.textContent)).toEqual([
        'CI failed',
        'Needs review',
        'Needs review',
      ]);
      const red = api.board.prs.find((p) => (p.ci as { fail?: number }).fail)!;
      const task = api.board.issues.find((i) => i.id === red.issue_id)!;
      expect(needs[0]!.querySelector('.td-t')).toHaveTextContent(`backend #${red.number} · ${red.title}`);
      expect(needs[0]!.querySelector('.td-t')).toHaveAttribute('href', red.url);
      expect(needs[0]!.querySelector('.td-m')).toHaveTextContent(
        `${task.key} · lint 2 failed · 12 passed · Sonnet`,
      );
      // the task ID links to the task; the task's own title is not on the row
      expect(needs[0]!.querySelector('.td-m a')).toHaveAttribute('href', `/?issue=${task.id}`);
      expect(needs[0]).not.toHaveTextContent(task.title);
      const log = needs[0]!.querySelector('.td-r')!.firstElementChild!;
      expect(log).toHaveTextContent('View log');
      expect(log).toHaveAttribute('href', 'https://github.com/acme/acme-backend/actions/runs/1');
      expect(log).toHaveAttribute('target', '_blank');
      const review = needs[1]!.querySelector('.td-r')!.firstElementChild!;
      expect(review).toHaveTextContent('Review');
      expect(review.getAttribute('href')).toMatch(/\/pull\/\d+\/files$/);

      // Open: running checks and the draft show a time; the approved one has "Merge…", which opens GitHub
      const open = [...sect(container, 'open')!.querySelectorAll('.td-row')];
      expect(open.map((r) => r.querySelector('.td-st')!.textContent)).toEqual([
        'CI running',
        'Draft',
        'Mergeable',
      ]);
      expect(open[0]!.querySelector('.td-m')).toHaveTextContent('HUB-12 · 7/9 passed, 2 running · Opus');
      expect(open[0]!.querySelector('.td-r')).toHaveTextContent('12 min ago');
      expect(open[1]!.querySelector('.td-m')).toHaveTextContent('HUB-12 · Draft · Opus');
      expect(open[2]!.querySelector('.td-m')).toHaveTextContent('HUB-12 · CI passed · Approved · Opus');
      const merge = open[2]!.querySelector('.td-r')!.firstElementChild!;
      expect(merge).toHaveTextContent('Merge…');
      expect(merge).toHaveAttribute('href', 'https://github.com/example/agent-hub/pull/4');
      expect(merge).toHaveAttribute('target', '_blank');
      expect(merge).toHaveAttribute('title', 'Merge on GitHub; the board never merges');

      // Merged: two rows, then "2 more"
      const merged = sect(container, 'merged')!;
      expect(merged.querySelectorAll('.td-row')).toHaveLength(2);
      expect(merged.querySelector('.td-row')).toHaveTextContent('agent-hub #101 · Merged 1');
      expect(merged.querySelector('.td-row .td-m')).toHaveTextContent(/^HUB-12$/);
      expect(merged.querySelector('.td-row .td-r')).toHaveTextContent('1 h ago');
      fireEvent.click(within(merged).getByRole('button', { name: '2 more' }));
      expect(merged.querySelectorAll('.td-row')).toHaveLength(4);
      // nothing was written: the page only reads the board
      expect(api.calls.filter((c) => c.method !== 'GET')).toEqual([]);
    });
  }

  it('leaves an empty section out, and says so when there is no PR at all', async () => {
    const api = stubApi({});
    api.board.prs = api.board.prs.filter((p) => (p.ci as { fail?: number }).fail);
    const first = renderUi(<PrsView />);
    await screen.findByText(/Needs you · 1/);
    expect(sect(first.container, 'open')).toBeNull();
    expect(sect(first.container, 'merged')).toBeNull();
    first.unmount();
    api.board.prs = [];
    renderUi(<PrsView />);
    expect(await screen.findByText('No open PRs')).toBeInTheDocument();
  });
});
