import { fireEvent, screen, within } from '@testing-library/react';

import { renderUi, stubApi } from '../workspace-tabs/test-utils';
import { DocsRoots } from './DocsRoots';

vi.mock('@agent-hub/ui/lib/material', () => ({ useMaterial: (on: boolean) => on }));

const scan = { at: 1, took_s: 0.1, docs: 3, error: '', scanning: false };
const reply = (roots: string[]) => ({
  roots: roots.map((value) => ({
    value,
    kind: value === '@progress' ? 'progress' : 'path',
    label: value === '@progress' ? 'Known progress page directories' : value,
    exists: value !== '~/gone',
    default: value !== '~/notes',
    dirs: [value],
    docs: 2,
  })),
  defaults: ['~/.claude/reports', '@progress'],
  scan,
});

describe('Settings · Doc directories', () => {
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
    expect(await screen.findByText('Known progress page directories')).toBeInTheDocument();
    expect(screen.getByText('~/gone').closest('.srow')).toHaveTextContent('directory not found');
    expect(screen.getByText('~/.claude/reports').closest('.srow')).toHaveTextContent(
      'Directory · default · 2 docs',
    );
    const add = screen.getByRole('button', { name: 'Add directory' });
    expect(add).toBeDisabled();
    fireEvent.change(screen.getByRole('textbox', { name: 'New doc directory' }), {
      target: { value: '~/notes' },
    });
    fireEvent.click(add);
    expect(await screen.findByText('~/notes')).toBeInTheDocument();
    const post = api.calls.find((c) => c.method === 'POST')!;
    expect(post.body).toEqual({ path: '~/notes' });
    expect(post.headers['X-Agent-Hub']).toBe('1');
    fireEvent.click(
      within(screen.getByText('~/gone').closest('.srow') as HTMLElement).getByRole('button', {
        name: 'Remove',
      }),
    );
    await vi.waitFor(() => expect(screen.queryByText('~/gone')).toBeNull());
    expect(api.calls.find((c) => c.method === 'DELETE')!.body).toEqual({ path: '~/gone' });
  });

  it('shows the server sentence when an add is refused', async () => {
    stubApi({
      'GET /api/v2/settings/docs-roots': reply([]),
      'POST /api/v2/settings/docs-roots': () => {
        throw Object.assign(new Error('The directory must be an absolute path'), { status: 400 });
      },
    });
    renderUi(<DocsRoots />);
    fireEvent.change(await screen.findByRole('textbox', { name: 'New doc directory' }), {
      target: { value: 'notes' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Add directory' }));
    expect(await screen.findByText('The directory must be an absolute path')).toBeInTheDocument();
  });
});
