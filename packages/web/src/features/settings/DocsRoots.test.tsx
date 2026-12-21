import { fireEvent, screen, within } from '@testing-library/react';

import { renderUi, stubApi } from '../workspace-tabs/test-utils';
import { DocsRoots } from './DocsRoots';

vi.mock('@agent-hub/ui/lib/material', () => ({ useMaterial: (on: boolean) => on }));

const scan = { at: 1, took_s: 0.1, docs: 3, error: '', scanning: false };
const reply = (roots: string[]) => ({
  roots: roots.map((value) => ({
    value,
    kind: value === '@progress' ? 'progress' : 'path',
    label: value === '@progress' ? '已知的进度页目录' : value,
    exists: value !== '~/gone',
    default: value !== '~/notes',
    dirs: [value],
    docs: 2,
  })),
  defaults: ['~/.claude/reports', '@progress'],
  scan,
});

describe('设置 · 文档目录', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('lists the roots, adds a path and removes one through the docs-roots API', async () => {
    let roots = ['~/.claude/reports', '@progress', '~/gone'];
    const api = stubApi({
      'GET /api/v2/settings/docs-roots': () => reply(roots),
      'POST /api/v2/settings/docs-roots': (c) => {
        roots = [...roots, (c.body as { path: string }).path];
        return { ok: true, roots };
      },
      'DELETE /api/v2/settings/docs-roots': (c) => {
        roots = roots.filter((r) => r !== (c.body as { path: string }).path);
        return { ok: true, roots };
      },
    });
    renderUi(<DocsRoots />);
    expect(await screen.findByText('已知的进度页目录')).toBeInTheDocument();
    expect(screen.getByText('~/gone').closest('.srow')).toHaveTextContent('目录不存在');
    expect(screen.getByText('~/.claude/reports').closest('.srow')).toHaveTextContent(
      '目录 · 默认 · 2 篇文档',
    );
    const add = screen.getByRole('button', { name: '添加目录' });
    expect(add).toBeDisabled();
    fireEvent.change(screen.getByRole('textbox', { name: '新文档目录' }), {
      target: { value: '~/notes' },
    });
    fireEvent.click(add);
    expect(await screen.findByText('~/notes')).toBeInTheDocument();
    const post = api.calls.find((c) => c.method === 'POST')!;
    expect(post.body).toEqual({ path: '~/notes' });
    expect(post.headers['X-Agent-Hub']).toBe('1');
    fireEvent.click(
      within(screen.getByText('~/gone').closest('.srow') as HTMLElement).getByRole('button', {
        name: '移除',
      }),
    );
    await vi.waitFor(() => expect(screen.queryByText('~/gone')).toBeNull());
    expect(api.calls.find((c) => c.method === 'DELETE')!.body).toEqual({ path: '~/gone' });
  });

  it('shows the server sentence when an add is refused', async () => {
    stubApi({
      'GET /api/v2/settings/docs-roots': reply([]),
      'POST /api/v2/settings/docs-roots': () => {
        throw Object.assign(new Error('目录要写绝对路径'), { status: 400 });
      },
    });
    renderUi(<DocsRoots />);
    fireEvent.change(await screen.findByRole('textbox', { name: '新文档目录' }), {
      target: { value: 'notes' },
    });
    fireEvent.click(screen.getByRole('button', { name: '添加目录' }));
    expect(await screen.findByText('目录要写绝对路径')).toBeInTheDocument();
  });
});
