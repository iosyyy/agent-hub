import { fireEvent, screen, waitFor, within } from '@testing-library/react';

import { LANG_NAMES, setLang } from '@/i18n';
import { zh } from '@/i18n/zh';

import { apiError, renderUi, stubApi } from '../workspace-tabs/test-utils';
import type { SettingsData } from '../workspace-tabs/types';
import { SettingsView } from './SettingsView';

vi.mock('@agent-hub/ui/lib/material', () => ({ useMaterial: (on: boolean) => on }));

const settings: SettingsData = {
  profiles: {
    opus: {
      name: 'opus',
      label: 'Claude Opus 5.5',
      executor: 'claude',
      model: 'claude-opus-5-5',
      cap: 1,
      extra_args: ['--add-dir', '../shared'],
      mcp_config: null,
      use_for: 'Hard problems',
      locked: { mcp_config: true, extra_args: true },
    },
    sonnet: {
      name: 'sonnet',
      label: 'Claude Sonnet 5.5',
      executor: 'claude',
      model: 'claude-sonnet-5-5',
      cap: 1,
      extra_args: [],
      mcp_config: null,
      use_for: 'Default profile',
      locked: { mcp_config: true, extra_args: true },
    },
  },
  default_profile: 'sonnet',
  editor: null,
  editor_resolved: { kind: 'command', value: '/usr/local/bin/idea' },
  terminal_app: 'Terminal',
  locked: { editor: true, terminal_app: true },
  switches: { browser_notifications: false, sound: false },
  executors: [{ name: 'claude', label: 'Claude Code', installed: true, path: '/c' }],
  config_path: '/Users/me/.claude/live-hub/config.json',
  ui: { skin: 'board-v2', skins: ['board-v2', 'material3'] },
};

function setup() {
  return stubApi({
    'GET /api/v2/settings': settings,
    'PATCH /api/v2/settings': ({ body }) => {
      const b = body as Record<string, unknown>;
      if ('editor' in b || 'terminal_app' in b)
        throw apiError(403, 'editor: this one can only be changed in config.json');
      return {
        ok: true,
        settings: {
          ...settings,
          ...(b.switches ? { switches: { ...settings.switches, ...(b.switches as object) } } : {}),
        },
      };
    },
    'GET /api/v2/tags': { tags: [{ id: 't_1', name: 'Frontend', color: '#579dff', count: 3 }] },
    'POST /api/v2/tags': ({ body }) => ({
      ok: true,
      tag: { id: 't_9', count: 0, ...(body as object) },
    }),
    'DELETE /api/v2/tags/t_1': { ok: true, deleted: 't_1' },
    'GET /api/v2/agents/claude/slash-commands': {
      executor: 'claude',
      commands: [{ name: '/review', description: 'Review changes', scope: 'user' }],
    },
    'GET /api/v2/repos/acme-h5': {
      name: 'acme-h5',
      short: 'h5',
      side: 'Frontend',
      path: '/r/h5',
      path_configured: '/r/h5',
      setup_script: 'pnpm i',
      cleanup_script: null,
      dev_script: 'pnpm dev',
      dev_port_env: 'PORT',
      copy_files: ['.env.local'],
      locked: {},
    },
  });
}

describe('SettingsView', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('a tier the health check marked blocked says so on its row', async () => {
    const api = setup();
    const caps = api.board.capabilities!;
    const at = Date.now() / 1000 - 600;
    caps.profiles = [
      {
        ...caps.profiles[0]!,
        name: 'opus',
        blocked: { reason: 'spend cap reached for this workspace', at },
      },
    ];
    renderUi(<SettingsView />);
    expect(
      await screen.findByText(/Unavailable: Workspace spend cap reached \(10 min ago\)/),
    ).toBeInTheDocument();
  });

  it('profile dialog: editable fields are inputs, file-only ones are read-only, and the PATCH carries no locked field', async () => {
    const api = setup();
    renderUi(<SettingsView />);
    await screen.findByText('claude-opus-5-5 · Concurrency 1 · Hard problems');
    fireEvent.click(screen.getAllByRole('button', { name: 'Edit' })[0]!);
    const dlg = await screen.findByRole('dialog', { name: 'Edit profile · opus' });
    expect(within(dlg).getByLabelText('Model')).toHaveValue('claude-opus-5-5');
    const locks = dlg.querySelectorAll('.lockv');
    expect(locks).toHaveLength(2);
    expect(locks[0]).toHaveTextContent('--add-dir ../shared');
    expect(locks[0]!.querySelector('input,textarea,select')).toBeNull();
    expect(dlg).toHaveTextContent('Set in /Users/me/.claude/live-hub/config.json');
    // a bad value blocks saving with the reason
    fireEvent.change(within(dlg).getByLabelText('Concurrency (1–8)'), { target: { value: '12' } });
    expect(within(dlg).getByRole('button', { name: 'Save' })).toBeDisabled();
    expect(within(dlg).getByRole('alert')).toHaveTextContent('Concurrency: Must be 1–8');
    fireEvent.change(within(dlg).getByLabelText('Concurrency (1–8)'), { target: { value: '2' } });
    fireEvent.click(within(dlg).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.calls.some((c) => c.method === 'PATCH')).toBe(true));
    const body = api.calls.find((c) => c.method === 'PATCH')!.body as {
      profiles: Record<string, Record<string, unknown>>;
    };
    expect(body.profiles.opus).toEqual({
      label: 'Claude Opus 5.5',
      executor: 'claude',
      model: 'claude-opus-5-5',
      use_for: 'Hard problems',
      cap: 2,
    });
    expect(JSON.stringify(body)).not.toMatch(/extra_args|mcp_config|locked/);
    expect(api.calls.find((c) => c.method === 'PATCH')!.headers['X-Agent-Hub']).toBe('1');
  });

  it('editor and terminal are shown read-only; switches change only on a click and say what they do', async () => {
    const api = setup();
    const { container } = renderUi(<SettingsView />);
    await screen.findByText('Browser notifications');
    expect(screen.getByText('When something needs you or CI fails')).toBeInTheDocument();
    const values = [...container.querySelectorAll('.lockpad .lockv .mono')].map(
      (e) => e.textContent,
    );
    expect(values).toEqual(['/usr/local/bin/idea (auto-detected)', 'Terminal']);
    expect(api.calls.filter((c) => c.method === 'PATCH')).toHaveLength(0);
    const sw = screen.getByRole('switch', { name: 'Browser notifications' });
    expect(sw).toHaveAttribute('aria-checked', 'false');
    fireEvent.click(sw);
    await screen.findByText('Browser notifications: now on');
    expect(api.calls.find((c) => c.method === 'PATCH')!.body).toEqual({
      switches: { browser_notifications: true },
    });
  });

  it('repo dialog: only dev_port_env is editable and a reserved name is refused before asking', async () => {
    const api = setup();
    renderUi(<SettingsView />);
    await screen.findByText('acme-h5 · Frontend');
    fireEvent.click(screen.getAllByRole('button', { name: 'Edit' })[2]!); // 2 profiles, then the first repo
    const dlg = await screen.findByRole('dialog', { name: 'Repo settings · acme-h5' });
    await within(dlg).findByText('pnpm i');
    expect(dlg.querySelectorAll('.lockv')).toHaveLength(5);
    expect(dlg.querySelectorAll('input')).toHaveLength(1);
    fireEvent.change(within(dlg).getByLabelText('dev port variable (dev_port_env)'), {
      target: { value: 'PATH' },
    });
    expect(within(dlg).getByRole('alert')).toHaveTextContent('PATH is reserved');
    expect(within(dlg).getByRole('button', { name: 'Save' })).toBeDisabled();
    expect(api.calls.some((c) => c.method === 'PATCH')).toBe(false);
  });

  it('tags: add and delete (with a confirm)', async () => {
    const api = setup();
    renderUi(<SettingsView />);
    await screen.findByText('Frontend');
    fireEvent.change(screen.getByLabelText('New tag name'), { target: { value: 'Security' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    await screen.findByText('Added tag "Security"');
    expect(api.calls.find((c) => c.method === 'POST')!.body).toEqual({
      name: 'Security',
      color: '#4bce97',
    });
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    const dlg = await screen.findByRole('dialog', { name: 'Delete the tag "Frontend"?' });
    expect(dlg).toHaveTextContent('Removes it from 3 tasks');
    fireEvent.click(within(dlg).getByRole('button', { name: 'Delete' }));
    await screen.findByText('Tag "Frontend" deleted');
  });

  it('the skin is saved with PATCH {ui: {skin}} and the saved one is marked', async () => {
    const api = setup();
    renderUi(<SettingsView />);
    // people see Classic / Material; the ids (board-v2 / material3) are what is saved
    const pick = await screen.findByRole('radio', { name: /^Material/ });
    expect(screen.getByRole('radio', { name: /^Classic/ })).toHaveAttribute('aria-checked', 'true');
    expect(document.querySelector('.skinpick')).not.toHaveTextContent(/board-v2|Material 3 \(default\)/);
    fireEvent.click(pick);
    await screen.findByText('Skin changed to Material');
    expect(api.calls.find((c) => c.method === 'PATCH')!.body).toEqual({
      ui: { skin: 'material3' },
    });
  });

  it('material3: settings rows use Material controls (switch, select, radio)', async () => {
    setup();
    const { container } = renderUi(<SettingsView />, 'material3');
    await screen.findByText('Browser notifications');
    expect(container.querySelector('md-switch[aria-label="Browser notifications"]')).not.toBeNull();
    expect(container.querySelector('md-outlined-select[label="Default profile"]')).not.toBeNull();
    expect(container.querySelectorAll('.skinpick md-radio')).toHaveLength(2);
    expect(container.querySelector('.lockv .sym')).toHaveTextContent('lock');
  });
});

describe('SettingsView · sections', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    setLang('en', false);
  });

  it.each(['board-v2', 'material3'] as const)(
    'a section list names every section, scrolls to one on click and marks it (%s)',
    async (skin) => {
      setup();
      const scrolled: string[] = [];
      Element.prototype.scrollIntoView = function (this: Element) {
        scrolled.push(this.id);
      };
      const { container } = renderUi(<SettingsView />, skin);
      await screen.findByText('Browser notifications');
      const nav = screen.getByRole('navigation', { name: 'Sections' });
      const items = within(nav).getAllByRole('button');
      expect(items.map((x) => x.textContent)).toEqual([
        'Appearance',
        'Language',
        'Agent profiles',
        'Executors',
        'Repos and scripts',
        'Switches',
        'Column limits',
        'Editor and terminal',
        'Tags',
        'Doc directories',
        'Slash commands',
      ]);
      // one section per entry, in the same order, each with the entry's words as its heading
      const sections = [...container.querySelectorAll('.settings > section')];
      expect(sections.map((x) => x.querySelector('h2')!.firstChild!.textContent)).toEqual(
        items.map((x) => x.textContent),
      );
      expect(sections.every((x) => x.id.startsWith('set-'))).toBe(true);
      expect(items[0]).toHaveAttribute('aria-current', 'true');
      fireEvent.click(within(nav).getByRole('button', { name: 'Column limits' }));
      expect(scrolled).toEqual(['set-board']);
      expect(within(nav).getByRole('button', { name: 'Column limits' })).toHaveAttribute(
        'aria-current',
        'true',
      );
      expect(items[0]).not.toHaveAttribute('aria-current');
      // the phone's select offers the same sections and follows the current one
      const sel = container.querySelector('.snav-sel select, .snav-sel md-outlined-select')!;
      expect(
        skin === 'material3' ? sel.getAttribute('value') : (sel as HTMLSelectElement).value,
      ).toBe('set-board');
      expect(sel.querySelectorAll('option, md-select-option')).toHaveLength(items.length);
    },
  );

  it('the section in view is marked while the page scrolls', async () => {
    setup();
    renderUi(<SettingsView />);
    await screen.findByText('Browser notifications');
    const nav = screen.getByRole('navigation', { name: 'Sections' });
    const tops: Record<string, number> = { 'set-appearance': -900, 'set-language': -300, 'set-profiles': 60 };
    for (const el of document.querySelectorAll<HTMLElement>('.settings > section'))
      el.getBoundingClientRect = () => ({ top: tops[el.id] ?? 900 }) as DOMRect;
    fireEvent.scroll(document.querySelector('.page')!);
    expect(within(nav).getByRole('button', { name: 'Agent profiles' })).toHaveAttribute(
      'aria-current',
      'true',
    );
  });

  it('Language is a section of its own and still switches at once', async () => {
    const api = setup();
    renderUi(<SettingsView />);
    await screen.findByText('Browser notifications');
    const lang = document.getElementById('set-language')!;
    expect(lang.querySelector('h2')).toHaveTextContent('Language');
    expect(document.getElementById('set-appearance')).not.toHaveTextContent('UI, CLI and agent notes');
    fireEvent.click(within(lang).getByText(LANG_NAMES.zh));
    await waitFor(() =>
      expect(api.calls.find((c) => c.method === 'PATCH')?.body).toEqual({ ui: { lang: 'zh' } }),
    );
  });

  it('a tier note equal to a shipped default is translated; a note the user wrote is kept', async () => {
    stubApi({
      'GET /api/v2/settings': {
        ...settings,
        profiles: {
          opus: { ...settings.profiles.opus!, use_for: 'design, cross-repo work, hard problems' },
          sonnet: { ...settings.profiles.sonnet!, use_for: 'My own note' },
        },
      },
    });
    setLang('zh', false);
    renderUi(<SettingsView />);
    const rows = await waitFor(() => {
      const found = [...document.querySelectorAll('#set-profiles .srow .tx')];
      expect(found.length).toBeGreaterThan(1);
      return found;
    });
    expect(rows[0]).toHaveTextContent(zh['design, cross-repo work, hard problems']);
    expect(rows[0]).not.toHaveTextContent('design, cross-repo work');
    expect(rows[1]).toHaveTextContent('My own note');
  });
});

describe('SettingsView · Executors', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('lists installed executors first with version and last check, and runs a check', async () => {
    const api = stubApi({
      'GET /api/v2/settings': {
        ...settings,
        executors: [
          { name: 'amp', label: 'Amp', installed: false, path: null },
          {
            name: 'gemini',
            label: 'Gemini CLI',
            installed: true,
            path: '/v/gemini',
            version: '0.74.1',
            tested: false,
          },
          {
            name: 'claude',
            label: 'Claude Code',
            installed: true,
            path: '/c',
            version: '2.1.336 (Claude Code)',
            tested: true,
            last_check: { ok: true, at: Date.now() / 1000 - 60, ms: 3200, note: 'Answered: OK' },
          },
        ],
      },
      'POST /api/v2/executors/gemini/check': {
        ok: true,
        check: { ok: false, at: Date.now() / 1000, ms: 900, note: 'Please set an Auth method' },
      },
      'GET /api/v2/tags': { tags: [] },
    });
    renderUi(<SettingsView />);
    const gem = (await screen.findByText('Gemini CLI')).closest('[data-executor]') as HTMLElement;
    expect(gem).toHaveTextContent('0.74.1 · /v/gemini · not tested here yet');
    const claude = screen
      .getByText('Claude Code', { selector: 'b' })
      .closest('[data-executor]') as HTMLElement;
    expect(claude).toHaveTextContent('Last test: works (3.2 s)');
    const rows = [...document.querySelectorAll('[data-executor]')].map(
      (x) => (x as HTMLElement).dataset.executor,
    );
    expect(rows.indexOf('amp')).toBe(rows.length - 1);
    fireEvent.click(within(gem).getByRole('button', { name: 'Test' }));
    await vi.waitFor(() =>
      expect(
        api.calls.some((c) => c.method === 'POST' && c.url.endsWith('/executors/gemini/check')),
      ).toBe(true),
    );
  });
  it('a failed try shows one line and keeps the raw output behind Details', async () => {
    const raw =
      'Gemini CLI is not running in a trusted directory. To proceed, either use --skip-trust ...';
    stubApi({
      'GET /api/v2/settings': {
        ...settings,
        executors: [
          {
            name: 'gemini',
            label: 'Gemini CLI',
            installed: true,
            path: '/v/gemini',
            version: '0.74.1',
            last_check: {
              ok: false,
              at: Date.now() / 1000 - 60,
              ms: 900,
              note: 'Folder not trusted: run gemini once in /data/executor-check and choose Trust',
              dir: '/data/executor-check',
              detail: raw,
            },
          },
        ],
      },
      'GET /api/v2/tags': { tags: [] },
    });
    renderUi(<SettingsView />);
    const gem = (await screen.findByText('Gemini CLI')).closest('[data-executor]') as HTMLElement;
    const line = gem.querySelector('.check-line') as HTMLElement;
    expect(line).toHaveTextContent('Folder not trusted: run gemini once in /data/executor-check');
    expect(line).not.toHaveTextContent('--skip-trust');
    const details = gem.querySelector('details.check-detail') as HTMLDetailsElement;
    expect(details.open).toBe(false);
    expect(within(details).getByText('Details')).toBeInTheDocument();
    expect(details.querySelector('pre')).toHaveTextContent(raw);
  });
});
