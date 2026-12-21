import { fireEvent, screen, waitFor, within } from '@testing-library/react';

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
      use_for: '难题',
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
      use_for: '默认档位',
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
        throw apiError(403, 'editor：这一项只能在 config.json 里改');
      return {
        ok: true,
        settings: {
          ...settings,
          ...(b.switches ? { switches: { ...settings.switches, ...(b.switches as object) } } : {}),
        },
      };
    },
    'GET /api/v2/tags': { tags: [{ id: 't_1', name: '前端', color: '#579dff', count: 3 }] },
    'POST /api/v2/tags': ({ body }) => ({
      ok: true,
      tag: { id: 't_9', count: 0, ...(body as object) },
    }),
    'DELETE /api/v2/tags/t_1': { ok: true, deleted: 't_1' },
    'GET /api/v2/agents/claude/slash-commands': {
      executor: 'claude',
      commands: [{ name: '/review', description: '审查改动', scope: 'user' }],
    },
    'GET /api/v2/repos/acme-h5': {
      name: 'acme-h5',
      short: 'h5',
      side: '前端',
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
      await screen.findByText(/暂不可用：工作区花费额度用完了（10 分钟前）/),
    ).toBeInTheDocument();
  });

  it('profile dialog: editable fields are inputs, file-only ones are read-only, and the PATCH carries no locked field', async () => {
    const api = setup();
    renderUi(<SettingsView />);
    await screen.findByText('claude-opus-5-5 · 并发 1 · 难题');
    fireEvent.click(screen.getAllByRole('button', { name: '编辑' })[0]!);
    const dlg = await screen.findByRole('dialog', { name: '编辑档位 · opus' });
    expect(within(dlg).getByLabelText('模型')).toHaveValue('claude-opus-5-5');
    const locks = dlg.querySelectorAll('.lockv');
    expect(locks).toHaveLength(2);
    expect(locks[0]).toHaveTextContent('--add-dir ../shared');
    expect(locks[0]!.querySelector('input,textarea,select')).toBeNull();
    expect(dlg).toHaveTextContent('只能在 /Users/me/.claude/live-hub/config.json 里改');
    // a bad value blocks saving with the reason
    fireEvent.change(within(dlg).getByLabelText('同时跑几个（1-8）'), { target: { value: '12' } });
    expect(within(dlg).getByRole('button', { name: '保存' })).toBeDisabled();
    expect(within(dlg).getByRole('alert')).toHaveTextContent('同时跑几个：要是 1-8 的整数');
    fireEvent.change(within(dlg).getByLabelText('同时跑几个（1-8）'), { target: { value: '2' } });
    fireEvent.click(within(dlg).getByRole('button', { name: '保存' }));
    await waitFor(() => expect(api.calls.some((c) => c.method === 'PATCH')).toBe(true));
    const body = api.calls.find((c) => c.method === 'PATCH')!.body as {
      profiles: Record<string, Record<string, unknown>>;
    };
    expect(body.profiles.opus).toEqual({
      label: 'Claude Opus 5.5',
      executor: 'claude',
      model: 'claude-opus-5-5',
      use_for: '难题',
      cap: 2,
    });
    expect(JSON.stringify(body)).not.toMatch(/extra_args|mcp_config|locked/);
    expect(api.calls.find((c) => c.method === 'PATCH')!.headers['X-Agent-Hub']).toBe('1');
  });

  it('editor and terminal are shown read-only; switches change only on a click and say what they do', async () => {
    const api = setup();
    const { container } = renderUi(<SettingsView />);
    await screen.findByText('浏览器通知');
    expect(screen.getByText('等你处理、CI 失败、突破时弹系统通知')).toBeInTheDocument();
    const values = [...container.querySelectorAll('.lockpad .lockv .mono')].map(
      (e) => e.textContent,
    );
    expect(values).toEqual(['/usr/local/bin/idea（自动找到）', 'Terminal']);
    expect(api.calls.filter((c) => c.method === 'PATCH')).toHaveLength(0);
    const sw = screen.getByRole('switch', { name: '浏览器通知' });
    expect(sw).toHaveAttribute('aria-checked', 'false');
    fireEvent.click(sw);
    await screen.findByText('浏览器通知：已打开');
    expect(api.calls.find((c) => c.method === 'PATCH')!.body).toEqual({
      switches: { browser_notifications: true },
    });
  });

  it('repo dialog: only dev_port_env is editable and a reserved name is refused before asking', async () => {
    const api = setup();
    renderUi(<SettingsView />);
    await screen.findByText('acme-h5 · 前端');
    fireEvent.click(screen.getAllByRole('button', { name: '编辑' })[2]!); // 2 profiles, then the first repo
    const dlg = await screen.findByRole('dialog', { name: '仓库设置 · acme-h5' });
    await within(dlg).findByText('pnpm i');
    expect(dlg.querySelectorAll('.lockv')).toHaveLength(5);
    expect(dlg.querySelectorAll('input')).toHaveLength(1);
    fireEvent.change(within(dlg).getByLabelText('dev 端口变量（dev_port_env）'), {
      target: { value: 'PATH' },
    });
    expect(within(dlg).getByRole('alert')).toHaveTextContent('不能用系统保留的变量 PATH');
    expect(within(dlg).getByRole('button', { name: '保存' })).toBeDisabled();
    expect(api.calls.some((c) => c.method === 'PATCH')).toBe(false);
  });

  it('tags: add and delete (with a confirm)', async () => {
    const api = setup();
    renderUi(<SettingsView />);
    await screen.findByText('前端');
    fireEvent.change(screen.getByLabelText('新标签名'), { target: { value: '安全' } });
    fireEvent.click(screen.getByRole('button', { name: '添加' }));
    await screen.findByText('已添加标签「安全」');
    expect(api.calls.find((c) => c.method === 'POST')!.body).toEqual({
      name: '安全',
      color: '#4bce97',
    });
    fireEvent.click(screen.getByRole('button', { name: '删除' }));
    const dlg = await screen.findByRole('dialog', { name: '删除标签「前端」？' });
    expect(dlg).toHaveTextContent('会从 3 个任务上去掉这个标签');
    fireEvent.click(within(dlg).getByRole('button', { name: '删除' }));
    await screen.findByText('已删除标签「前端」');
  });

  it('the skin is saved with PATCH {ui: {skin}} and the saved one is marked', async () => {
    const api = setup();
    renderUi(<SettingsView />);
    const pick = await screen.findByRole('radio', { name: /Material 3/ });
    expect(screen.getByRole('radio', { name: /board-v2/ })).toHaveAttribute('aria-checked', 'true');
    fireEvent.click(pick);
    await screen.findByText('界面已换成 Material 3');
    expect(api.calls.find((c) => c.method === 'PATCH')!.body).toEqual({
      ui: { skin: 'material3' },
    });
  });

  it('material3: settings rows use Material controls (switch, select, radio)', async () => {
    setup();
    const { container } = renderUi(<SettingsView />, 'material3');
    await screen.findByText('浏览器通知');
    expect(container.querySelector('md-switch[aria-label="浏览器通知"]')).not.toBeNull();
    expect(container.querySelector('md-outlined-select[label="默认档位"]')).not.toBeNull();
    expect(container.querySelectorAll('.skinpick md-radio')).toHaveLength(2);
    expect(container.querySelector('.lockv .sym')).toHaveTextContent('lock');
  });
});

describe('SettingsView · 执行器', () => {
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
            last_check: { ok: true, at: Date.now() / 1000 - 60, ms: 3200, note: '回答了：OK' },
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
    expect(gem).toHaveTextContent('0.74.1 · /v/gemini · 按官方文档接的，还没在本机跑过');
    const claude = screen
      .getByText('Claude Code', { selector: 'b' })
      .closest('[data-executor]') as HTMLElement;
    expect(claude).toHaveTextContent('上次试：能用（3.2 秒）');
    const rows = [...document.querySelectorAll('[data-executor]')].map(
      (x) => (x as HTMLElement).dataset.executor,
    );
    expect(rows.indexOf('amp')).toBe(rows.length - 1);
    fireEvent.click(within(gem).getByRole('button', { name: '试一下' }));
    await vi.waitFor(() =>
      expect(
        api.calls.some((c) => c.method === 'POST' && c.url.endsWith('/executors/gemini/check')),
      ).toBe(true),
    );
  });
});
