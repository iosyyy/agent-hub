import type { SpendDay, SpendHours, SpendModel, SpendReport, SpendSession } from '@shared/types';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';

import { renderUi, stubApi } from '../workspace-tabs/test-utils';
import { cacheHit, dayCols, percent, series, stackOf, ticks, tickText } from './chart';
import {
  money,
  notCountedText,
  planPercent,
  requirementHref,
  requirementName,
  share,
  tierHref,
  tokensText,
} from './spend';
import { SpendView } from './SpendView';

const drawn = vi.hoisted(() => ({ last: null as null | { series: { id: string; data: { name: string; value: number[] }[] }[] } }));
vi.mock('./echarts-bars', () => ({
  mount: () => ({ set: (o: never) => (drawn.last = o), resize: () => {}, dispose: () => {} }),
}));
/** The drawn values of one column, bottom to top, without the empty ones. */
const column = (name: string) =>
  drawn.last!.series
    .map((x) => {
      const [, lo = 0, hi = 0] = x.data.find((d) => d.name === name)?.value ?? [];
      return [x.id, Number((hi - lo).toFixed(6))] as const;
    })
    .filter(([, v]) => v > 0);

vi.mock('@agent-hub/ui/lib/material', () => ({ useMaterial: (on: boolean) => on }));

const model = (over: Partial<SpendModel>): SpendModel => ({
  model: 'claude-opus-5-5',
  vendor: 'claude',
  slot: 0,
  conversations: 3,
  input: 1_000_000,
  output: 500_000,
  cache_read: 97_000_000,
  cache_write: 2_000_000,
  tokens: 100_500_000,
  cost: 30,
  plan: 2,
  free: false,
  estimated: true,
  ...over,
});
const MODELS = [
  model({}),
  model({ model: 'gpt-6.3-astra', vendor: 'openai', slot: 1, tokens: 20_000_000, cost: 10, plan: 1 }),
  model({ model: 'gemini-4-neon', vendor: 'gemini', slot: 2, tokens: 5_000_000, cost: 1.5, plan: null }),
  model({ model: 'claude-haiku-5-5', slot: null, tokens: 1_000_000, cost: 0.3, plan: 0.02 }),
  model({ model: 'codex-auto-review', vendor: 'openai', slot: null, tokens: 9_000_000, cost: null, plan: null }),
];
const day = (d: string, k: number): SpendDay => ({
  day: d,
  cost: 6 * k,
  plan: 0.4 * k,
  tokens: 1_000_000 * k,
  vendors: { claude: 4 * k, openai: 2 * k, gemini: 0 },
  models: {
    'claude-opus-5-5': { cost: 4 * k, plan: 0.3 * k, tokens: 700_000 * k },
    'gpt-6.3-astra': { cost: 1.5 * k, plan: 0.1 * k, tokens: 200_000 * k },
    'claude-haiku-5-5': { cost: 0.5 * k, plan: 0, tokens: 100_000 * k },
  },
});
const DAYS = ['16', '17', '18', '19', '20', '21', '22'].map((d, n) => day(`2026-12-${d}`, n + 1));
const session = (n: number, over: Partial<SpendSession> = {}): SpendSession => ({
  key: `claude-cli:s${n}`,
  title: `Conversation ${n}`,
  source: 'claude-cli',
  vendor: 'claude',
  issue_id: null,
  models: ['claude-opus-5-5'],
  first_day: '2026-12-20',
  last_day: '2026-12-22',
  tokens: 1_000_000 * n,
  cost: 1 / n,
  plan: 0.1 / n,
  estimated: true,
  ...over,
});

const report = (over: Partial<SpendReport> = {}): SpendReport => ({
  range: '7d',
  days: 7,
  from: '2026-12-16',
  to: '2026-12-22',
  totals: {
    cost: 41.8,
    plan: 3.02,
    daily_average: 5.97,
    tokens: 38_200_000,
    estimated: true,
    top_task: { id: 'i_hub12', key: 'HUB-12', title: 'Split the core into modules', cost: 3.1, plan: 0.2, estimated: true },
  },
  by_day: DAYS,
  quota: [
    { vendor: 'claude', tier: 'max_5x', month_usd: 100, known: true, used: 59, at: 1797919927, resets_at: null, rated: true },
    { vendor: 'openai', tier: 'plus', month_usd: 20, known: true, used: 97, at: 1797919927, resets_at: 1798341487, rated: true },
  ],
  by_model: MODELS,
  by_session: [
    session(1, { title: '', issue_id: 'i_hub12', models: ['claude-opus-5-5', 'claude-haiku-5-5'] }),
    ...Array.from({ length: 11 }, (_, n) => session(n + 2)),
  ],
  sessions: 12,
  by_requirement: [
    { id: 'p_shop', title: 'Checkout redesign', key: 'SHOP-7', tasks: 4, tokens: 14_100_000, cost: 15.2, plan: 1, estimated: true },
    { id: 'p_plain', title: '', key: '', tasks: 6, tokens: 19_800_000, cost: 11.4, plan: 2, estimated: false },
    { id: null, title: '', key: '', tasks: 12, tokens: 8_300_000, cost: 8.1, plan: 0.5, estimated: true },
  ],
  by_tier: [
    { tier: 'opus', label: 'Opus', vendor: 'claude', conversations: 18, tokens: 20_400_000, cost: 27.9, plan: 2, estimated: true },
    { tier: 'codex', label: 'Codex', vendor: 'openai', conversations: 22, tokens: 9_100_000, cost: 8.6, plan: 1, estimated: true },
  ],
  not_counted: [
    { source: 'antigravity', label: 'Antigravity', reason: 'no_usage', count: 2, tokens: 0 },
    { source: 'no-price', label: 'codex-auto-review', reason: 'no_price', count: 5, tokens: 1_200_000 },
  ],
  scanning: false,
  updating: false,
  scanned_at: 1,
  ...over,
});
const hours = (over: Partial<SpendHours> = {}): SpendHours => ({
  day: '2026-12-20',
  cost: 6,
  tokens: 1_000_000,
  kept: true,
  hours: Array.from({ length: 24 }, (_, hour) => ({
    hour,
    cost: hour === 9 ? 6 : 0,
    plan: 0,
    tokens: hour === 9 ? 1_000_000 : 0,
    models: (hour === 9
      ? { 'claude-opus-5-5': { cost: 6, plan: 0, tokens: 1_000_000 } }
      : {}) as SpendHours['hours'][number]['models'],
  })),
  ...over,
});
const none = { cost: 0, plan: 0, daily_average: 0, tokens: 0, estimated: false, top_task: null };

describe('usage helpers', () => {
  it('formats money, tokens, shares of a plan and axis steps', () => {
    expect([money(41.8), money(0), money(0.004), money(1893.11), money(12345.6)]).toEqual([
      '$41.80', '$0.00', '<$0.01', '$1,893', '$12,346',
    ]);
    expect([tokensText(950), tokensText(12_300), tokensText(38_200_000), tokensText(8_674_400_000)]).toEqual([
      '950', '12.3K', '38.2M', '8.67B',
    ]);
    expect([planPercent(92, 20), planPercent(20, 20), planPercent(0.05, 20), planPercent(0, 20), planPercent(300, 20)]).toEqual([
      '460%', '100%', '<1%', '0%', '1,500%',
    ]);
    expect([ticks(0), ticks(7), ticks(42), ticks(780)]).toEqual([[0], [0, 2, 4, 6, 8], [0, 20, 40, 60], [0, 200, 400, 600, 800]]);
    expect([tickText(0.5, 'cost'), tickText(1500, 'plan'), tickText(2_500_000, 'tokens'), tickText(0, 'tokens')]).toEqual([
      '$0.5', '$1,500', '2.5M', '0',
    ]);
    expect([percent(1, 4), percent(0, 4), percent(1, 100_000)]).toEqual(['25.0%', '0%', '<0.1%']);
    expect([share(15.2, 15.2), share(7.1, 15.2), share(0.01, 15.2), share(0, 15.2), share(1, 0)]).toEqual([100, 47, 2, 0, 0]);
    expect(cacheHit([model({ input: 1, cache_write: 1, cache_read: 98 })])).toBe(98);
    expect(cacheHit([])).toBeNull();
  });

  it('models without a colour share Other; a hidden one leaves the stack', () => {
    const all = series(MODELS, 'cost');
    expect(all.map((s) => [s.id, s.slot, s.value])).toEqual([
      ['claude-opus-5-5', 0, 30], ['gpt-6.3-astra', 1, 10], ['gemini-4-neon', 2, 1.5], ['other', null, 0.3],
    ]);
    // a model whose vendor has no quota data is not in the plan view
    expect(series(MODELS, 'plan').map((s) => s.id)).toEqual(['claude-opus-5-5', 'gpt-6.3-astra', 'other']);
    const col = dayCols(DAYS)[0]!;
    expect(stackOf(col, all, 'cost', new Set()).map((s) => [s.id, s.value])).toEqual([
      ['claude-opus-5-5', 4], ['gpt-6.3-astra', 1.5], ['other', 0.5],
    ]);
    expect(stackOf(col, all, 'cost', new Set(['claude-opus-5-5'])).map((s) => s.id)).toEqual(['gpt-6.3-astra', 'other']);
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

describe('Usage page', () => {
  // most tests look at the list-price view; the default is the plan view
  beforeEach(() => localStorage.setItem('ah.usage.measure', 'cost'));
  afterEach(() => {
    vi.unstubAllGlobals();
    localStorage.clear();
  });
  const cellsOf = (row: Element) => Array.from(row.children).map((x) => x.textContent);

  for (const skin of ['board-v2', 'material3'] as const) {
    it(`${skin}: figures, plan meters, chart, models, conversations, requirements, agents`, async () => {
      stubApi({ 'GET /api/v2/spend': report() });
      const { container } = renderUi(<SpendView />, skin);
      expect(await screen.findByText('API billing · Total, 7 days')).toBeInTheDocument();
      expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Usage');
      expect(Array.from(container.querySelectorAll('.stats-c')).map((x) => cellsOf(x))).toEqual([
        ['Plan quota · Total, 7 days', '$3.02', '3% of $120 a month'],
        ['API billing · Total, 7 days', '$41.80', '$5.97 a day · peak 12-22'],
        ['Tokens', '38.2M', '97.0% of input from cache'],
        ['Most expensive task', '$3.10', 'Split the core into modules'],
      ]);
      expect(container.querySelector('a.stats-c')).toHaveAttribute('href', '/issue?id=i_hub12');
      expect(container.querySelectorAll('.uc-col')).toHaveLength(7);
      await waitFor(() => expect(column('2026-12-22')).toEqual([['claude-opus-5-5', 28], ['gpt-6.3-astra', 10.5], ['other', 3.5]]));
      expect(Array.from(container.querySelectorAll('.uc-legend button')).map((x) => x.textContent)).toEqual([
        'claude-opus-5-5 71.8%', 'gpt-6.3-astra 23.9%', 'gemini-4-neon 3.6%', 'Other 0.7%',
      ]);
      const byModel = screen.getByRole('table', { name: 'By model' });
      const rows = Array.from(byModel.querySelectorAll('.spd-tr:not(.hd)'));
      expect(cellsOf(rows[0]!)).toEqual(['claude-opus-5-5', '1.0M', '500.0K', '97.0M', '2.0M', '100.5M', '$30.00', '$2.00', '71.8%']);
      expect(cellsOf(rows[4]!).slice(5)).toEqual(['9.0M', '—', '—', '0%']); // no price: never $0
      const convs = screen.getByRole('table', { name: 'By conversation' });
      expect(convs.querySelectorAll('.spd-tr:not(.hd)')).toHaveLength(10);
      expect(convs.querySelector('a.spd-tr')).toHaveAttribute('href', '/issue?id=i_hub12');
      expect(convs.querySelector('a.spd-tr')).toHaveTextContent('Untitled conversationclaude-opus-5-5 +112-22');
      fireEvent.click(screen.getByText('2 more'));
      expect(convs.querySelectorAll('.spd-tr:not(.hd)')).toHaveLength(12);
      const req = screen.getByRole('region', { name: 'By requirement' });
      expect(Array.from(req.querySelectorAll('a')).map((a) => a.getAttribute('href'))).toEqual([
        '/project?id=p_shop', '/project?id=p_plain', '/inbox',
      ]);
      const nc = screen.getByRole('region', { name: 'Not counted' });
      expect(nc).toHaveTextContent('codex-auto-reviewno price · 1.2M tokens');
    });
  }

  it('the measure moves the chart, the order of the rows and their figures', async () => {
    stubApi({ 'GET /api/v2/spend': report() });
    renderUi(<SpendView />);
    await screen.findByText('API billing · Total, 7 days');
    const group = within(screen.getByRole('group', { name: 'Measure' }));
    const req = () => Array.from(screen.getByRole('region', { name: 'By requirement' }).querySelectorAll('a b')).map((x) => x.textContent);
    expect(req()).toEqual(['$15.20', '$11.40', '$8.10']);
    fireEvent.click(group.getByRole('button', { name: 'Plan quota' }));
    expect(req()).toEqual(['$2.00', '$1.00', '$0.50']);
    // what the plan view cannot show is named, with the way to see it
    const left = document.querySelector('.spd-left')!;
    expect(left).toHaveTextContent('Not drawn, no quota data: codex-auto-review 9.0M · gemini-4-neon 5.0M Show tokens');
    fireEvent.click(screen.getByText('Show tokens'));
    expect(req()).toEqual(['19.8M', '14.1M', '8.3M']);
    expect(document.querySelector('.spd-left')).toBeNull();
  });

  it('a free model reads Free in the table and is not listed as missing', async () => {
    const free = { free: true, cost: 0, plan: 0 };
    const by_model = MODELS.map((x) => (x.model === 'codex-auto-review' ? { ...x, ...free } : x));
    stubApi({ 'GET /api/v2/spend': { ...report(), by_model } });
    renderUi(<SpendView />);
    await screen.findByText('API billing · Total, 7 days');
    expect(document.querySelector('.spd-left')).toBeNull();
    const row = document.querySelector('[data-row="codex-auto-review"]')!;
    expect(cellsOf(row).slice(5)).toEqual(['9.0M', 'Free', 'Free', '0%']);
  });

  it('a click on a day opens its hours, and back; the legend hides a model', async () => {
    const api = stubApi({ 'GET /api/v2/spend?range=7d': report(), 'GET /api/v2/spend?day=2026-12-20': hours() });
    const { container } = renderUi(<SpendView />);
    await screen.findByText('API billing · Total, 7 days');
    const last = () => column('2026-12-22').length;
    await waitFor(() => expect(drawn.last).not.toBeNull());
    fireEvent.click(screen.getByRole('button', { name: /^gpt-6.3-astra/ }));
    expect(last()).toBe(2);
    fireEvent.click(screen.getByText('Show all'));
    expect(last()).toBe(3);
    fireEvent.mouseEnter(container.querySelectorAll('.uc-col')[4]!);
    expect(container.querySelector('.uc-tip')).toHaveTextContent('Sun 12-20claude-opus-5-5$20.00gpt-6.3-astra$7.50Other$2.50Total$30.00');
    fireEvent.click(screen.getByRole('button', { name: 'Sun 12-20 · $30.00' }));
    await waitFor(() => expect(container.querySelectorAll('.uc-col')).toHaveLength(24));
    expect(screen.getByRole('img', { name: '09:00–10:00 · $6.00' })).toBeInTheDocument();
    fireEvent.click(screen.getByText(/← Sun 12-20/));
    expect(container.querySelectorAll('.uc-col')).toHaveLength(7);
    expect(api.calls.map((c) => c.url).filter((u) => u.includes('day='))).toEqual(['/api/v2/spend?day=2026-12-20']);
  });

  it('switches the range; today opens on its hours', async () => {
    stubApi({
      'GET /api/v2/spend?range=7d': report(),
      'GET /api/v2/spend?range=30d': report({ range: '30d', days: 30, totals: { ...report().totals, cost: 120.5 } }),
      'GET /api/v2/spend?range=today': report({ range: 'today', days: 1, by_day: DAYS.slice(-1) }),
      'GET /api/v2/spend?day=2026-12-22': hours({ day: '2026-12-22', kept: false, tokens: 0 }),
    });
    const { container } = renderUi(<SpendView />);
    await screen.findByText('API billing · Total, 7 days');
    const group = screen.getByRole('group', { name: 'Range' });
    const btn = (name: string) => within(group).getByRole('button', { name });
    expect([btn('Today'), btn('7 days'), btn('30 days')].map((b) => b.getAttribute('aria-pressed'))).toEqual(['false', 'true', 'false']);
    fireEvent.click(btn('30 days'));
    expect(await screen.findByText('API billing · Total, 30 days')).toBeInTheDocument();
    expect(container.querySelectorAll('.stats-c b')[1]).toHaveTextContent('$120.50');
    fireEvent.click(btn('Today'));
    expect(await screen.findByText('API billing · Total today')).toBeInTheDocument();
    expect(await screen.findByText('No hourly figures for this day')).toBeInTheDocument();
  });

  it('opens on the plan view, and keeps the last choice in this browser', async () => {
    localStorage.clear();
    stubApi({ 'GET /api/v2/spend': report() });
    const a = renderUi(<SpendView />);
    await screen.findByText('API billing · Total, 7 days');
    const measure = () => within(screen.getByRole('group', { name: 'Measure' }));
    expect(measure().getAllByRole('button').map((b) => `${b.textContent}:${b.getAttribute('aria-pressed')}`)).toEqual([
      'Plan quota:true', 'API billing:false', 'Tokens:false',
    ]);
    expect(a.container.querySelectorAll('.stats-c')[3]).toHaveTextContent('$0.20');
    fireEvent.click(measure().getByRole('button', { name: 'API billing' }));
    expect(a.container.querySelectorAll('.stats-c')[3]).toHaveTextContent('$3.10');
    a.unmount();
    renderUi(<SpendView />);
    await screen.findByText('API billing · Total, 7 days');
    expect(measure().getByRole('button', { name: 'API billing' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('without quota readings there is no plan view: it opens on list prices', async () => {
    localStorage.clear();
    stubApi({ 'GET /api/v2/spend': report({ quota: [] }) });
    const { container } = renderUi(<SpendView />);
    await screen.findByText('API billing · Total, 7 days');
    expect(cellsOf(container.querySelectorAll('.stats-c')[0]!)).toEqual(['Plan quota · Total, 7 days', '—', 'No quota readings yet']);
    const measure = within(screen.getByRole('group', { name: 'Measure' }));
    expect(measure.queryByRole('button', { name: 'Plan quota' })).toBeNull();
    expect(measure.getByRole('button', { name: 'API billing' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('says that the figures are still being caught up, not that there are none', async () => {
    const old = { totals: none, by_model: [], by_session: [], sessions: 0, by_requirement: [], by_tier: [], not_counted: [] };
    let n = 0;
    stubApi({ 'GET /api/v2/spend': () => (n++ ? report() : report({ ...old, updating: true })) });
    renderUi(<SpendView />);
    expect(await screen.findByText('Adding the latest usage…')).toHaveAttribute('role', 'status');
    expect(screen.queryByText('No usage in this range')).toBeNull();
    await waitFor(() => expect(screen.queryByText('Adding the latest usage…')).toBeNull(), { timeout: 5000 });
    expect(n).toBeGreaterThan(1); // asked again in seconds, not a minute
  });

  it('today never draws the whole day as one column while its hours are on their way', async () => {
    localStorage.setItem('ah.usage.range', 'today');
    let send: (h: SpendHours) => void = () => {};
    const later = new Promise<SpendHours>((ok) => {
      send = ok;
    });
    const day = report().to;
    stubApi({ 'GET /api/v2/spend': report({ range: 'today', days: 1, by_day: [DAYS.at(-1)!] }) });
    const stub = globalThis.fetch;
    vi.stubGlobal('fetch', async (u: string, o?: RequestInit) =>
      u.includes('day=') ? new Response(JSON.stringify(await later)) : stub(u, o),
    );
    const { container } = renderUi(<SpendView />);
    await screen.findByText('Per hour');
    expect(container.querySelectorAll('.uc-col')).toHaveLength(24);
    send(hours({ day }));
    await waitFor(() => expect(container.querySelector('.uc-col[aria-label^="09:00"]')).toHaveAttribute('aria-label', expect.stringContaining('6.00')));
  });

  it('says so while the first count runs, when there is nothing, and when the request fails', async () => {
    const bare = { totals: none, by_model: [], by_session: [], sessions: 0, by_requirement: [], by_tier: [], not_counted: [] };
    stubApi({ 'GET /api/v2/spend': report({ ...bare, scanning: true }) });
    const a = renderUi(<SpendView />);
    expect(await screen.findByText('Counting usage for the first time…')).toHaveAttribute('role', 'status');
    a.unmount();
    vi.unstubAllGlobals();
    stubApi({ 'GET /api/v2/spend': report(bare) });
    const b = renderUi(<SpendView />);
    expect(await screen.findByText('No usage in this range')).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Not counted' })).toBeNull();
    b.unmount();
    vi.unstubAllGlobals();
    stubApi({});
    renderUi(<SpendView />);
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent("Couldn't load usage: "));
  });
});
