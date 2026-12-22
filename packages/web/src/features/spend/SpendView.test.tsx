import type { SpendReport } from '@shared/types';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';

import { renderUi, stubApi } from '../workspace-tabs/test-utils';
import {
  chartSummary,
  dayLabel,
  maxDay,
  money,
  notCountedText,
  requirementHref,
  requirementName,
  share,
  stack,
  tierHref,
  tokensText,
} from './spend';
import { SpendView } from './SpendView';

vi.mock('@agent-hub/ui/lib/material', () => ({ useMaterial: (on: boolean) => on }));

const report = (over: Partial<SpendReport> = {}): SpendReport => ({
  range: '7d',
  days: 7,
  from: '2026-12-16',
  to: '2026-12-22',
  totals: {
    cost: 41.8,
    daily_average: 5.97,
    tokens: 38_200_000,
    estimated: true,
    top_task: { id: 'i_hub12', key: 'HUB-12', title: 'Split the core into modules', cost: 3.1, estimated: true },
  },
  by_day: [
    ['2026-12-16', 3.8, 1.0, 0],
    ['2026-12-17', 5.7, 1.2, 0],
    ['2026-12-18', 4.9, 2.0, 0],
    ['2026-12-19', 1.3, 0.4, 0],
    ['2026-12-20', 2.8, 0.6, 0.7],
    ['2026-12-21', 6.4, 1.9, 1.1],
    ['2026-12-22', 5.1, 1.5, 1.4],
  ].map(([day, claude, openai, gemini]) => ({
    day: day as string,
    cost: Number(claude) + Number(openai) + Number(gemini),
    tokens: 1_000_000,
    vendors: { claude: Number(claude), openai: Number(openai), gemini: Number(gemini) },
  })),
  by_requirement: [
    { id: 'p_shop', title: 'Checkout redesign', key: 'SHOP-7', tasks: 4, tokens: 14_100_000, cost: 15.2, estimated: true },
    { id: 'p_plain', title: '', key: '', tasks: 6, tokens: 9_800_000, cost: 11.4, estimated: false },
    { id: null, title: '', key: '', tasks: 12, tokens: 8_300_000, cost: 8.1, estimated: true },
  ],
  by_tier: [
    { tier: 'opus', label: 'Opus', vendor: 'claude', conversations: 18, tokens: 20_400_000, cost: 27.9, estimated: true },
    { tier: 'codex', label: 'Codex', vendor: 'openai', conversations: 22, tokens: 9_100_000, cost: 8.6, estimated: true },
    { tier: 'gemini', label: 'Gemini', vendor: 'gemini', conversations: 3, tokens: 4_500_000, cost: 3.2, estimated: true },
  ],
  not_counted: [
    { source: 'antigravity', label: 'Antigravity', reason: 'no_usage', count: 2, tokens: 0 },
    { source: 'no-price', label: 'codex-auto-review', reason: 'no_price', count: 5, tokens: 1_200_000 },
  ],
  scanning: false,
  scanned_at: 1,
  ...over,
});

describe('spend helpers', () => {
  it('formats money and tokens', () => {
    expect([money(41.8), money(0), money(0.004), money(1893.11), money(12345.6)]).toEqual([
      '$41.80', '$0.00', '<$0.01', '$1,893', '$12,346',
    ]);
    expect([tokensText(950), tokensText(12_300), tokensText(38_200_000), tokensText(8_674_400_000)]).toEqual([
      '950', '12.3K', '38.2M', '8.67B',
    ]);
  });

  it('labels days by range and sizes the bars against the tallest day', () => {
    expect([dayLabel('2026-12-16', '7d'), dayLabel('2026-12-22', '7d'), dayLabel('2026-12-22', '30d'), dayLabel('2026-12-22', 'today')]).toEqual([
      'Wed', 'Tue', '22', 'Today',
    ]);
    const r = report();
    const max = maxDay(r.by_day);
    expect(max).toBeCloseTo(9.4);
    expect(stack(r.by_day[5]!, max).map((s) => [s.vendor, Math.round(s.pct)])).toEqual([
      ['gemini', 12], ['openai', 20], ['claude', 68],
    ]);
    expect(stack(r.by_day[0]!, 0).every((s) => s.pct === 0)).toBe(true);
    expect([share(15.2, 15.2), share(7.1, 15.2), share(0.01, 15.2), share(0, 15.2), share(1, 0)]).toEqual([100, 47, 2, 0, 0]);
    expect(chartSummary(r).startsWith('Wed $4.80, Thu $6.90')).toBe(true);
  });

  it('names and links the rows', () => {
    const [a, b, c] = report().by_requirement;
    expect([requirementName(a!), requirementName(b!), requirementName(c!)]).toEqual([
      'SHOP-7 Checkout redesign', 'Untitled requirement', 'Unsorted',
    ]);
    expect([requirementHref(a!), requirementHref(c!)]).toEqual(['/project?id=p_shop', '/inbox']);
    expect(tierHref({ tier: 'opus' })).toBe('/list?agent=opus');
    expect(report().not_counted.map(notCountedText)).toEqual(['no usage data · 2 conversations', 'no price · 1.2M tokens']);
  });
});

describe('SpendView', () => {
  afterEach(() => vi.unstubAllGlobals());

  for (const skin of ['board-v2', 'material3'] as const) {
    it(`${skin}: totals, the chart, both tables and what is not counted`, async () => {
      stubApi({ 'GET /api/v2/spend': report() });
      const { container } = renderUi(<SpendView />, skin);
      expect(await screen.findByText('Total, 7 days')).toBeInTheDocument();
      expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Spend');
      const stats = Array.from(container.querySelectorAll('.spd-stat')).map((x) => x.textContent);
      expect(stats).toEqual(['$41.80est.Total, 7 days', '$5.97est.Daily average', '38.2MTokens', '$3.10est.Most expensive task']);
      expect(container.querySelector('a.spd-stat')).toHaveAttribute('href', '/issue?id=i_hub12');
      expect(container.querySelectorAll('.spd-col')).toHaveLength(7);
      expect(Array.from(container.querySelectorAll('.spd-col > span')).map((x) => x.textContent)).toEqual([
        'Wed', 'Thu', 'Fri', 'Sat', 'Sun', 'Mon', 'Tue',
      ]);
      expect(Array.from(container.querySelectorAll('.spd-legend span')).map((x) => x.textContent)).toEqual(['Claude', 'Codex', 'Gemini']);
      expect(screen.getByRole('img')).toHaveAccessibleName(/^Wed \$4\.80/);
      const req = screen.getByRole('region', { name: 'By requirement' });
      expect(Array.from(req.querySelectorAll('.spd-row.hd span')).map((x) => x.textContent)).toEqual(['Requirement', 'Tasks', 'Tokens', 'Cost', '']);
      const rows = Array.from(req.querySelectorAll<HTMLAnchorElement>('a.spd-row'));
      expect(rows.map((a) => a.getAttribute('href'))).toEqual(['/project?id=p_shop', '/project?id=p_plain', '/inbox']);
      expect(rows[0]).toHaveTextContent('SHOP-7 Checkout redesign414.1M$15.20est.');
      expect(rows[1]!.querySelector('.spd-est')).toBeNull(); // the CLI reported this one: not an estimate
      expect(rows[0]!.querySelector<HTMLElement>('.spd-bar i')!.style.width).toBe('100%');
      expect(rows[2]!.querySelector<HTMLElement>('.spd-bar i')!.style.width).toBe('53%');
      const tiers = screen.getByRole('region', { name: 'By agent' });
      expect(Array.from(tiers.querySelectorAll('.spd-row.hd span')).map((x) => x.textContent)).toEqual(['Profile', 'Conversations', 'Tokens', 'Cost', '']);
      expect(Array.from(tiers.querySelectorAll('a.spd-row')).map((a) => a.getAttribute('href'))).toEqual([
        '/list?agent=opus', '/list?agent=codex', '/list?agent=gemini',
      ]);
      expect(tiers.querySelectorAll('svg.agent-logo')).toHaveLength(3);
      // the range choices say which one is on, in both skins
      const ranges = within(screen.getByRole('group', { name: 'Range' }));
      expect(ranges.getAllByRole('button').map((b) => `${b.textContent}:${b.getAttribute('aria-pressed')}`)).toEqual([
        'Today:false', '7 days:true', '30 days:false',
      ]);
      const nc = screen.getByRole('region', { name: 'Not counted' });
      expect(nc).toHaveTextContent('Antigravityno usage data · 2 conversations');
      expect(nc).toHaveTextContent('codex-auto-reviewno price · 1.2M tokens');
    });
  }

  it('switches the range and marks the chosen one', async () => {
    const api = stubApi({
      'GET /api/v2/spend?range=7d': report(),
      'GET /api/v2/spend?range=30d': report({ range: '30d', days: 30, totals: { ...report().totals, cost: 120.5 } }),
      'GET /api/v2/spend?range=today': report({ range: 'today', days: 1, by_day: report().by_day.slice(-1) }),
    });
    renderUi(<SpendView />);
    await screen.findByText('Total, 7 days');
    const group = screen.getByRole('group', { name: 'Range' });
    const btn = (name: string) => within(group).getByRole('button', { name });
    expect([btn('Today'), btn('7 days'), btn('30 days')].map((b) => b.getAttribute('aria-pressed'))).toEqual(['false', 'true', 'false']);
    fireEvent.click(btn('30 days'));
    expect(await screen.findByText('Total, 30 days')).toBeInTheDocument();
    expect(screen.getByText('$120.50')).toBeInTheDocument();
    expect(btn('30 days')).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(btn('Today'));
    expect(await screen.findByText('Total today')).toBeInTheDocument();
    expect(document.querySelectorAll('.spd-col')).toHaveLength(1);
    expect(api.calls.map((c) => c.url).filter((u) => u.includes('/spend'))).toEqual([
      '/api/v2/spend?range=7d', '/api/v2/spend?range=30d', '/api/v2/spend?range=today',
    ]);
  });

  it('says so while the first count runs, when there is nothing, and when the request fails', async () => {
    stubApi({
      'GET /api/v2/spend': report({
        scanning: true,
        totals: { cost: 0, daily_average: 0, tokens: 0, estimated: false, top_task: null },
        by_requirement: [],
        by_tier: [],
        not_counted: [],
      }),
    });
    const a = renderUi(<SpendView />);
    expect(await screen.findByText('Counting usage for the first time…')).toHaveAttribute('role', 'status');
    expect(document.querySelector('.spd-est')).toBeNull(); // nothing priced: nothing marked as an estimate
    a.unmount();
    vi.unstubAllGlobals();
    stubApi({
      'GET /api/v2/spend': report({
        totals: { cost: 0, daily_average: 0, tokens: 0, estimated: false, top_task: null },
        by_requirement: [],
        by_tier: [],
        not_counted: [],
      }),
    });
    const b = renderUi(<SpendView />);
    expect(await screen.findByText('No usage in this range')).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Not counted' })).toBeNull();
    b.unmount();
    vi.unstubAllGlobals();
    stubApi({});
    renderUi(<SpendView />);
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Couldn\'t load spend: '));
  });
});
