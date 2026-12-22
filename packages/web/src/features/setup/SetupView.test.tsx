import type { SetupRow, SetupStatus } from '@shared/types';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';

import { SETUP_NAV, USAGE_NAV } from '@/lib/pages-nav';

import { renderUi, stubApi } from '../workspace-tabs/test-utils';
import { bytesText, howSteps, rowDetail, rowLabel, shortVersion, stateText, summaryText } from './setup';
import { SetupBanner } from './SetupBanner';
import { SetupView } from './SetupView';

vi.mock('@agent-hub/ui/lib/material', () => ({ useMaterial: (on: boolean) => on }));

const NOW = 1_800_000_000;
const row = (id: string, kind: SetupRow['kind'], state: SetupRow['state'], extra: Partial<SetupRow> = {}): SetupRow => ({
  id,
  kind,
  state,
  ...extra,
});
const status = (over: Partial<SetupStatus> = {}): SetupStatus => ({
  checked_at: NOW,
  now: NOW,
  counts: { ok: 9, attention: 2, missing: 1 },
  hooks_installed: true,
  groups: [
    {
      id: 'claude',
      label: 'Claude Code',
      vendor: 'claude',
      rows: [
        row('claude.hooks', 'hooks', 'ok', { agent: 'claude', events: 7, file: '~/.claude/settings.json' }),
        row('claude.mcp', 'mcp', 'ok', { agent: 'claude', name: 'agent-hub', tools: 23 }),
        row('claude.runs', 'runs', 'ok', {
          agent: 'claude',
          executor: 'claude',
          binary: 'claude',
          version: '2.1.40',
          action: 'test',
          tested_at: NOW - 120,
          test_ok: true,
        }),
      ],
    },
    {
      id: 'codex',
      label: 'Codex',
      vendor: 'openai',
      rows: [
        row('codex.hooks', 'hooks', 'attention', { agent: 'codex', events: 7, reason: 'trust', action: 'how' }),
        row('codex.mcp', 'mcp', 'ok', { agent: 'codex', name: 'agent-hub', pre_approved: true }),
        row('codex.runs', 'runs', 'ok', { agent: 'codex', executor: 'codex', binary: 'codex', version: '0.177.3', action: 'test' }),
      ],
    },
    {
      id: 'antigravity',
      label: 'Antigravity / Gemini',
      vendor: 'gemini',
      rows: [
        row('antigravity.hooks', 'hooks', 'attention', { agent: 'antigravity', events: 4, reason: 'restart', action: 'how' }),
        row('antigravity.mcp', 'mcp', 'ok', { agent: 'antigravity', name: 'agent-hub', shared: true }),
        row('gemini.cli', 'gemini', 'missing', { agent: 'gemini', reason: 'not_installed', action: 'install' }),
      ],
    },
    {
      id: 'hub',
      label: '',
      vendor: null,
      rows: [
        row('hub.data', 'data', 'ok', { path: '~/.claude/live-hub', db_version: 12, size_bytes: 48 * 1024 * 1024 }),
        row('hub.proxy', 'proxy', 'ok', { ports: [18810, 18889] }),
        row('hub.github', 'github', 'ok', { cli: true, signed_in: true, refreshed_at: NOW - 190 }),
      ],
    },
  ],
  ...over,
});
const rowEl = (id: string) => document.querySelector<HTMLElement>(`[data-row="${id}"]`)!;

describe('setup wording', () => {
  it('words every row from its facts', () => {
    const s = status();
    const all = s.groups.flatMap((g) => g.rows);
    expect(all.map(rowLabel)).toEqual([
      'Hooks', 'MCP', 'Can it run', 'Hooks', 'MCP', 'Can it run', 'Hooks', 'MCP', 'Gemini CLI', 'Data dir', 'Live proxy', 'GitHub',
    ]);
    expect(all.map((r) => rowDetail(r, NOW))).toEqual([
      '7 events · in ~/.claude/settings.json',
      'agent-hub · 23 tools',
      'claude 2.1 · tested 2 min ago',
      'Installed, but Codex doesn\'t trust these hooks yet',
      'agent-hub · writes pre-approved',
      'codex 0.177',
      'Plugin installed; restart Antigravity to load it',
      'Uses the existing agent-hub config',
      'No hooks installed',
      '~/.claude/live-hub · database v12 · 48 MB',
      'Ports 18810–18889',
      'gh signed in · PRs refreshed 3 min ago',
    ]);
    expect(all.map(stateText)).toEqual([
      'OK', 'OK', 'OK', 'Needs your trust', 'OK', 'OK', 'Restart needed', 'OK', 'Not installed', 'OK', 'OK', 'OK',
    ]);
    expect(summaryText(s)).toBe('9 OK · 2 need attention');
    expect(summaryText({ counts: { ok: 1, attention: 1, missing: 0 } })).toBe('1 OK · 1 needs attention');
  });

  it('words the other states', () => {
    const d = (r: SetupRow) => `${stateText(r)} | ${rowDetail(r, NOW)}`;
    expect(d(row('x', 'hooks', 'missing', { agent: 'antigravity', reason: 'no_app' }))).toBe('Not found | Antigravity isn\'t on this Mac');
    expect(d(row('x', 'hooks', 'attention', { agent: 'claude', reason: 'partial', events: 1 }))).toBe('Incomplete | 1 event · some are missing');
    expect(d(row('x', 'hooks', 'attention', { agent: 'codex', reason: 'hooks_off', events: 7 }))).toBe('Turned off | Installed, but hooks are turned off in Codex');
    expect(d(row('x', 'mcp', 'missing', { agent: 'codex', reason: 'not_configured' }))).toBe('Not installed | Not configured');
    expect(d(row('x', 'runs', 'missing', { binary: 'codex', reason: 'not_found' }))).toBe('Not found | codex not found');
    expect(d(row('x', 'runs', 'attention', { binary: 'claude', version: '2.1.40', reason: 'test_failed', note: 'Not signed in: run claude' }))).toBe(
      'Test failed | claude 2.1 · Not signed in: run claude',
    );
    expect(d(row('x', 'gemini', 'ok', { agent: 'gemini', events: 6, mcp: true, version: '0.74.1' }))).toBe('OK | 6 events · MCP configured · gemini 0.74');
    expect(d(row('x', 'proxy', 'attention', { reason: 'not_running', ports: [18810, 18889] }))).toBe('Not running | Ports 18810–18889 · not running');
    expect(d(row('x', 'github', 'attention', { reason: 'sign_in' }))).toBe('Not signed in | gh isn\'t signed in');
    expect(d(row('x', 'github', 'missing', { reason: 'not_found' }))).toBe('Not found | gh not found');
    expect(shortVersion('0.177.3')).toBe('0.177');
    expect([bytesText(2048), bytesText(48 * 1024 * 1024), bytesText(3 * 1024 ** 3)]).toEqual(['2 KB', '48 MB', '3.0 GB']);
  });

  it('has steps for everything only the user can do, and none otherwise', () => {
    const steps = (kind: SetupRow['kind'], reason: string) => howSteps(row('x', kind, 'attention', { reason, binary: 'codex' }));
    expect(steps('hooks', 'trust').title).toBe('Trust the hooks in Codex');
    expect(steps('hooks', 'restart').steps).toEqual(['Quit Antigravity', 'Open it again', 'Come back and check again']);
    expect(steps('github', 'sign_in').steps[0]).toBe('Run in a terminal: gh auth login');
    expect(steps('proxy', 'not_running').steps[0]).toBe('Run in a terminal: hub ensure');
    expect(steps('runs', 'not_found').title).toBe('Install the codex CLI');
    for (const [k, r] of [['hooks', 'hooks_off'], ['hooks', 'migrated'], ['github', 'not_found']] as const)
      expect(steps(k, r).steps.length).toBeGreaterThan(1);
    expect(steps('hooks', 'not_installed').steps).toEqual([]);
  });

  it('exports the navigation entries for the sidebar', () => {
    expect([USAGE_NAV.href, USAGE_NAV.label, USAGE_NAV.icon.symbol]).toEqual(['/usage', 'Usage', 'bar_chart']);
    expect([SETUP_NAV.href, SETUP_NAV.label, SETUP_NAV.icon.symbol]).toEqual(['/setup', 'Setup check', 'fact_check']);
    expect(SETUP_NAV.active('/setup') && !SETUP_NAV.active('/spend') && USAGE_NAV.active('/spend')).toBe(true);
  });
});

describe('SetupView', () => {
  afterEach(() => vi.unstubAllGlobals());

  for (const skin of ['board-v2', 'material3'] as const) {
    it(`${skin}: draws the groups, rows, states and one action per row that needs one`, async () => {
      stubApi({ 'GET /api/v2/setup': status() });
      const { container } = renderUi(<SetupView />, skin);
      expect(await screen.findByText('9 OK · 2 need attention')).toBeInTheDocument();
      expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Setup check');
      expect(Array.from(container.querySelectorAll('.stp-card h2')).map((h) => h.textContent)).toEqual([
        'Claude Code', 'Codex', 'Antigravity / Gemini', 'The hub',
      ]);
      expect(container.querySelectorAll('.stp-row')).toHaveLength(12);
      expect(container.querySelectorAll('.stp-card h2 svg.agent-logo')).toHaveLength(3);
      expect(rowEl('codex.hooks').querySelector('.stp-state')).toHaveClass('attention');
      expect(rowEl('codex.hooks').querySelector('.stp-state')).toHaveTextContent('! Needs your trust');
      expect(rowEl('gemini.cli').querySelector('.stp-state')).toHaveTextContent('✕ Not installed');
      expect(rowEl('claude.hooks').querySelector('.stp-state')).toHaveTextContent('✓ OK');
      const acts = (id: string) => rowEl(id).querySelector('.stp-act')!.textContent;
      expect([acts('claude.hooks'), acts('claude.runs'), acts('codex.hooks'), acts('gemini.cli'), acts('hub.data')]).toEqual([
        '', 'Test', 'How', 'Install', '',
      ]);
    });
  }

  it('Install shows the dry run first and writes only after the confirm', async () => {
    let installed = false;
    const api = stubApi({
      'GET /api/v2/setup': () =>
        installed ? status({ counts: { ok: 10, attention: 2, missing: 0 } }) : status(),
      'POST /api/v2/setup/install': ({ body }) => {
        const b = body as { agent: string; dry_run: boolean };
        if (!b.dry_run) installed = true;
        return {
          ok: true,
          agent: b.agent,
          dry_run: b.dry_run,
          files: [{ path: '~/.gemini/settings.json', change: 'update', backup: true }],
          commands: [],
          notes: ['Restart the CLI'],
        };
      },
    });
    renderUi(<SetupView />);
    await screen.findByText('9 OK · 2 need attention');
    fireEvent.click(within(rowEl('gemini.cli')).getByRole('button', { name: 'Install' }));
    const dlg = await screen.findByRole('dialog', { name: 'Install for Gemini CLI?' });
    expect(within(dlg).getByText('~/.gemini/settings.json')).toBeInTheDocument();
    expect(within(dlg).getByText('changed, backup kept')).toBeInTheDocument();
    expect(within(dlg).getByText('Restart the CLI')).toBeInTheDocument();
    const posts = () => api.calls.filter((c) => c.method === 'POST').map((c) => c.body);
    expect(posts()).toEqual([{ agent: 'gemini', dry_run: true }]); // nothing written yet
    fireEvent.click(within(dlg).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(posts()).toHaveLength(1);
    fireEvent.click(within(rowEl('gemini.cli')).getByRole('button', { name: 'Install' }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Install' }));
    expect(await screen.findByText('Installed')).toBeInTheDocument();
    expect(posts()[2]).toEqual({ agent: 'gemini', dry_run: false });
    expect(await screen.findByText('10 OK · 2 need attention')).toBeInTheDocument();
    expect(api.calls.some((c) => c.url === '/api/v2/setup?fresh=1')).toBe(true);
  });

  it('says so when a step of the install failed', async () => {
    stubApi({
      'GET /api/v2/setup': status(),
      'POST /api/v2/setup/install': ({ body }) => ({
        ok: true,
        agent: 'gemini',
        dry_run: (body as { dry_run: boolean }).dry_run,
        files: [],
        commands: [],
        notes: [],
        failed: ['failed claude mcp add: FileNotFoundError'],
      }),
    });
    renderUi(<SetupView />);
    await screen.findByText('9 OK · 2 need attention');
    fireEvent.click(within(rowEl('gemini.cli')).getByRole('button', { name: 'Install' }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Install' }));
    expect(await screen.findByText('failed claude mcp add: FileNotFoundError')).toBeInTheDocument();
    expect(screen.queryByText('Installed')).toBeNull();
  });

  it('Test runs the executor check and says how it went', async () => {
    const api = stubApi({
      'GET /api/v2/setup': status(),
      'POST /api/v2/executors/codex/check': { ok: true, check: { ok: true, ms: 1400, note: 'Answered: OK' } },
    });
    renderUi(<SetupView />);
    await screen.findByText('9 OK · 2 need attention');
    fireEvent.click(within(rowEl('codex.runs')).getByRole('button', { name: 'Test' }));
    expect(await screen.findByText('codex works (1.4 s)')).toBeInTheDocument();
    expect(api.calls.some((c) => c.url === '/api/v2/setup?fresh=1')).toBe(true);
  });

  it('How opens the steps and Esc closes them', async () => {
    stubApi({ 'GET /api/v2/setup': status() });
    renderUi(<SetupView />);
    await screen.findByText('9 OK · 2 need attention');
    const how = within(rowEl('codex.hooks')).getByRole('button', { name: 'How' });
    fireEvent.click(how);
    const pop = screen.getByRole('dialog', { name: 'Trust the hooks in Codex' });
    expect(within(pop).getAllByRole('listitem')).toHaveLength(3);
    expect(how).toHaveAttribute('aria-expanded', 'true');
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(how);
    fireEvent.mouseDown(document.body);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('Check again asks for a fresh check; an error is said, not hidden', async () => {
    const api = stubApi({ 'GET /api/v2/setup': status() });
    renderUi(<SetupView />);
    await screen.findByText('9 OK · 2 need attention');
    fireEvent.click(screen.getByRole('button', { name: /Check again/ }));
    await waitFor(() => expect(api.calls.map((c) => c.url)).toContain('/api/v2/setup?fresh=1'));
    vi.unstubAllGlobals();
    stubApi({});
    renderUi(<SetupView />);
    expect(await screen.findByRole('alert')).toHaveTextContent('Couldn\'t check the setup: ');
  });
});

describe('SetupBanner', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  it('shows one line while no agent has hooks, links to /setup and stays dismissed', async () => {
    stubApi({ 'GET /api/v2/setup': status({ hooks_installed: false }) });
    const first = renderUi(<SetupBanner />);
    const line = (await screen.findByText('No agent reports to the hub yet')).closest<HTMLElement>('.stp-banner')!;
    expect(line).toHaveAttribute('role', 'status');
    expect(within(line).getByRole('link', { name: 'Set up' })).toHaveAttribute('href', '/setup');
    fireEvent.click(within(line).getByRole('button', { name: 'Dismiss' }));
    expect(document.querySelector('.stp-banner')).toBeNull();
    first.unmount();
    const api = stubApi({ 'GET /api/v2/setup': status({ hooks_installed: false }) });
    renderUi(<SetupBanner />);
    await waitFor(() => expect(api.calls.some((c) => c.url === '/api/v2/board')).toBe(true));
    expect(document.querySelector('.stp-banner')).toBeNull();
    expect(api.calls.some((c) => c.url.startsWith('/api/v2/setup'))).toBe(false); // dismissed: not even asked
  });

  it('is silent once any agent reports', async () => {
    const api = stubApi({ 'GET /api/v2/setup': status() });
    renderUi(<SetupBanner />);
    await waitFor(() => expect(api.calls.some((c) => c.url === '/api/v2/setup')).toBe(true));
    await new Promise((r) => setTimeout(r, 20));
    expect(document.querySelector('.stp-banner')).toBeNull();
  });
});
