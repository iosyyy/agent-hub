import type { Today } from '@shared/types';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';

import { renderUi, stubApi } from '../workspace-tabs/test-utils';
import { TodayView } from './TodayView';

vi.mock('@agent-hub/ui/lib/material', () => ({ useMaterial: (on: boolean) => on }));

const NOW = new Date(2026, 11, 22, 10, 30).getTime() / 1000;
const SEEN = new Date(2026, 11, 21, 22, 40).getTime() / 1000;

const sample = (over: Partial<Today> = {}): Today => ({
  now: NOW,
  seen_at: SEEN,
  since: SEEN,
  counts: { needs: 2, running: 2, done: 5, stuck: 1, spend_usd: 6.4 },
  needs: [
    { kind: 'approval', issue_id: 'i_a', key: 'SHOP-10', title: 'Checkout', tool: 'Bash', summary: 'pnpm db:migrate' },
    {
      kind: 'ci_failed',
      issue_id: 'i_b',
      key: 'SHOP-52',
      title: 'Tests',
      pr: { url: 'https://github.com/acme/acme-backend/pull/12', repo: 'acme/acme-backend', number: 12 },
      fail: 1,
      failed: ['lint'],
    },
    { kind: 'stuck', issue_id: 'i_c', key: 'HUB-7', title: 'Listen', minutes: 42 },
  ],
  done: [
    {
      kind: 'merged',
      issue_id: 'i_d',
      key: 'HUB-1',
      title: 'Remember the filters',
      at: NOW - 7200,
      pr: { url: 'https://github.com/example/agent-hub/pull/7', repo: 'example/agent-hub', number: 7 },
    },
    { kind: 'done', issue_id: 'i_e', key: 'SHOP-48', title: 'Empty answer on the home page', at: NOW - 10800 },
    {
      kind: 'review',
      issue_id: 'i_f',
      key: 'SHOP-50',
      title: 'Net-value backtest',
      at: NOW - 18000,
      pr: { url: 'https://github.com/example/agent-hub/pull/9', repo: 'example/agent-hub', number: 9 },
    },
    { kind: 'done', issue_id: 'i_g', key: 'SHOP-51', title: 'Fourth', at: NOW - 20000 },
    { kind: 'done', issue_id: 'i_h', key: 'SHOP-53', title: 'Fifth', at: NOW - 21000 },
  ],
  running: [
    {
      issue_id: 'i_r1',
      key: 'SHOP-10',
      title: 'Optimize the chat agent',
      vendor: 'claude',
      model: 'Opus 5.5',
      progress: '72',
      status: 'Running the tests',
      last_at: NOW - 240,
    },
    {
      issue_id: 'i_r2',
      key: 'SHOP-12',
      title: 'After-sales helper',
      vendor: 'gemini',
      model: '',
      progress: null,
      status: '',
      last_at: NOW - 5,
    },
  ],
  spend: {
    total_usd: 6.4,
    by: [
      { vendor: 'claude', label: 'Opus', usd: 4.1 },
      { vendor: 'openai', label: 'Codex', usd: 1.7 },
      { vendor: 'gemini', label: 'Gemini', usd: 0.6 },
    ],
    hours: Array.from({ length: 24 }, (_, h) => (h < 11 ? h / 10 : 0)),
  },
  ...over,
});

const sect = (c: HTMLElement, id: string) => c.querySelector<HTMLElement>(`[data-sect="${id}"]`)!;

describe('Today', () => {
  afterEach(() => vi.unstubAllGlobals());

  for (const skin of ['board-v2', 'material3'] as const) {
    it(`shows the five numbers and the four lists · ${skin}`, async () => {
      const api = stubApi({ 'GET /api/v2/today': sample() });
      const { container } = renderUi(<TodayView />, skin);
      await screen.findByText('SHOP-10 wants to run');
      expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Today');
      expect(container.querySelector('.td-since')).toHaveTextContent(
        'Since you last looked (yesterday 22:40)',
      );
      const tiles = [...container.querySelectorAll('.td-tile')].map((x) => x.textContent);
      expect(tiles).toEqual(['2Needs you', '2Running now', '5Got done', '1Maybe stuck', "$6.40Today's spend"]);

      // Needs you: approval, failed CI, maybe stuck; each row has one "Take a look" that opens the task panel
      const needs = sect(container, 'needs');
      const rows = [...needs.querySelectorAll('.td-row')];
      expect(rows.map((r) => r.querySelector('.td-st')!.textContent)).toEqual([
        'Approve',
        'CI failed',
        'Maybe stuck',
      ]);
      expect(rows[0]!.querySelector('code')).toHaveTextContent('pnpm db:migrate');
      expect(rows[1]).toHaveTextContent("SHOP-52's PR #12: lint failed");
      expect(rows[2]).toHaveTextContent('HUB-7 is In progress but quiet for 42 min');
      const looks = [...needs.querySelectorAll('.td-r')].map((x) => x.firstElementChild!);
      expect(looks.map((b) => b.getAttribute('href'))).toEqual([
        '/?issue=i_a',
        '/?issue=i_b',
        '/?issue=i_c',
      ]);
      expect(looks.every((b) => b.textContent === 'Take a look')).toBe(true);

      // Done: three rows, then "2 more"
      const done = sect(container, 'done');
      expect([...done.querySelectorAll('.td-row')].map((r) => r.querySelector('.td-st')!.textContent)).toEqual([
        'Merged',
        'Done',
        'In review',
      ]);
      expect(done.querySelector('.td-row')).toHaveTextContent('HUB-1 Remember the filters · PR #7');
      expect(done.querySelector('.td-row .td-r')).toHaveTextContent('2 h ago');
      const more = within(done).getByRole('button', { name: '2 more' });
      fireEvent.click(more);
      expect(done.querySelectorAll('.td-row')).toHaveLength(5);
      fireEvent.click(within(done).getByRole('button', { name: 'Show less' }));
      expect(done.querySelectorAll('.td-row')).toHaveLength(3);

      // Running: the agent's logo and progress, the status line, the last activity
      const run = [...sect(container, 'running').querySelectorAll('.td-row')];
      expect(run).toHaveLength(2);
      expect(run[0]!.querySelector('.td-st svg.agent-logo')).toHaveAttribute('data-vendor', 'claude');
      expect(run[0]!.querySelector('.td-st')).toHaveTextContent('72%');
      expect(run[0]!.querySelector('.td-sub')).toHaveTextContent('Running the tests');
      expect(run[0]!.querySelector('.td-r')).toHaveTextContent('4 min ago');
      expect(run[1]!.querySelector('.td-st svg.agent-logo')).toHaveAttribute('data-vendor', 'gemini');
      expect(run[1]!.querySelector('.td-sub')).toBeNull();

      // Spend: the total, one bar per hour (the hours ahead marked), the split and a link to the details
      const spend = sect(container, 'spend');
      expect(spend.querySelector('.td-h')).toHaveTextContent("Today's spend · $6.40");
      const bars = [...spend.querySelectorAll('.td-bars i')];
      expect(bars).toHaveLength(24);
      expect(bars.filter((b) => b.classList.contains('ahead'))).toHaveLength(14); // 10:00 and later
      expect(spend.querySelector('.td-by')).toHaveTextContent('Opus $4.10 · Codex $1.70 · Gemini $0.60');
      expect(within(spend).getByRole('link', { name: /See details/ })).toHaveAttribute('href', '/spend');

      // opening the page reads; it never moves the time it counts from
      expect(api.calls.filter((c) => c.method !== 'GET')).toEqual([]);
    });
  }

  it('"Mark all as seen" posts once and reads the page again', async () => {
    let seen = SEEN;
    const api = stubApi({
      'GET /api/v2/today': () => sample(seen === SEEN ? {} : { seen_at: seen, since: seen, done: [] }),
      'POST /api/v2/today/seen': () => {
        seen = NOW;
        return { ok: true, seen_at: seen };
      },
    });
    const { container } = renderUi(<TodayView />);
    await screen.findByText('SHOP-10 wants to run');
    fireEvent.click(screen.getByRole('button', { name: 'Mark all as seen' }));
    await waitFor(() =>
      expect(container.querySelector('.td-since')).toHaveTextContent('Since you last looked (today 10:30)'),
    );
    const posts = api.calls.filter((c) => c.method === 'POST');
    expect(posts.map((c) => c.url)).toEqual(['/api/v2/today/seen']);
    expect(posts[0]!.headers['X-Agent-Hub']).toBe('1');
    expect(sect(container, 'done')).toHaveTextContent('Nothing new since then');
    expect(await screen.findByText('Marked as seen')).toBeInTheDocument();
  });

  it('without hourly data the bars are left out; empty lists say so; never marked says the last 24 hours', async () => {
    stubApi({
      'GET /api/v2/today': sample({
        seen_at: null,
        needs: [],
        done: [],
        running: [],
        counts: { needs: 0, running: 0, done: 0, stuck: 0, spend_usd: 0 },
        spend: { total_usd: 0, by: [] },
      }),
    });
    const { container } = renderUi(<TodayView />);
    await screen.findByText('Nothing needs you');
    expect(container.querySelector('.td-since')).toHaveTextContent('Last 24 hours');
    expect(container.querySelector('.td-bars')).toBeNull();
    expect(sect(container, 'spend')).toHaveTextContent('Nothing spent today');
    expect(sect(container, 'done')).toHaveTextContent('Nothing new since then');
    expect(sect(container, 'running')).toHaveTextContent('No agent is running');
    expect(container.querySelector('.td-more')).toBeNull();
  });

  it('asks for the chosen project only', async () => {
    window.history.replaceState(null, '', '/today?space=SHOP');
    const { useUrlState } = await import('@/lib/url-state');
    useUrlState.setState({ space: 'SHOP' });
    try {
      const api = stubApi({ 'GET /api/v2/today': sample() });
      renderUi(<TodayView />);
      await screen.findByText('SHOP-10 wants to run');
      expect(api.calls.some((c) => c.url === '/api/v2/today?space=SHOP')).toBe(true);
    } finally {
      useUrlState.setState({ space: '' });
      window.history.replaceState(null, '', '/');
    }
  });

  it('says what failed when the hub does not answer', async () => {
    stubApi({});
    renderUi(<TodayView />);
    expect(await screen.findByRole('alert')).toHaveTextContent('No stub in this test for GET /api/v2/today');
  });
});
