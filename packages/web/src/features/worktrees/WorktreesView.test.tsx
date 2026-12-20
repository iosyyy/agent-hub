import { fireEvent, screen, waitFor, within } from '@testing-library/react';

import { renderUi, stubApi } from '../workspace-tabs/test-utils';
import type { WorktreeRow } from '../workspace-tabs/types';
import { cleanupResult, shortPath, summary, widOf } from './worktrees';
import { WorktreesView } from './WorktreesView';

vi.mock('@agent-hub/ui/lib/material', () => ({ useMaterial: (on: boolean) => on }));

const row = (path: string, extra: Partial<WorktreeRow> = {}): WorktreeRow => ({
  path: `/Users/me/code/${path}`,
  repo: 'agent-hub',
  branch: 'hub/x',
  size_kb: 1024,
  run_id: null,
  issue_id: null,
  run_state: null,
  orphaned: true,
  ...extra,
});
const live = row('agent-hub/.claude/worktrees/hub-hub-12-actions', {
  run_id: 'r_hub12a',
  issue_id: 'i_hub12',
  run_state: 'running',
  orphaned: false,
  size_kb: 412000,
});
const orphan = row('agent-hub/.claude/worktrees/hub-design-copy', { size_kb: 96000 });

describe('worktrees helpers', () => {
  it('finds the board workspace of a run, sums sizes, shortens paths', () => {
    const api = stubApi({});
    expect(widOf(api.board, live)).toBe('w_r_hub12a');
    expect(widOf(api.board, row('x', { run_id: 'r_unknown' }))).toBe('w_hub-run_r_unknown');
    expect(widOf(api.board, orphan)).toBe('');
    expect(summary([live, orphan])).toEqual({ count: 2, size: '496 MB', orphans: 1 });
    expect(shortPath({ ...orphan, repo_path: '/Users/me/code/agent-hub' })).toBe(
      'agent-hub/.claude/worktrees/hub-design-copy',
    );
    expect(
      cleanupResult({
        ok: true,
        dry_run: false,
        would_remove: [],
        removed: [orphan],
        kept: [{ ...orphan, note: '有没提交的改动' }],
      }),
    ).toBe('删掉了 1 个孤儿 worktree；保留 1 个（有没提交的改动）。分支都保留。');
    vi.unstubAllGlobals();
  });
});

describe('WorktreesView', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('clean-up asks for a dry run first, lists what would go, and only then removes', async () => {
    let rows = [live, orphan];
    const api = stubApi({
      'GET /api/v2/worktrees': () => ({ worktrees: rows }),
      'POST /api/v2/worktrees/cleanup': ({ body }) => {
        const dry = (body as { dry_run: boolean }).dry_run;
        if (dry) return { ok: true, dry_run: true, would_remove: [orphan], removed: [], kept: [] };
        rows = [live];
        return { ok: true, dry_run: false, would_remove: [], removed: [orphan], kept: [] };
      },
    });
    const { container } = renderUi(<WorktreesView />);
    await screen.findByText('agent-hub/.claude/worktrees/hub-design-copy');
    expect(container.querySelector('.title')).toHaveTextContent('2 个 · 共 496 MB1 个孤儿');
    expect(container.querySelector('.wtr.orph')).toHaveTextContent('孤儿');
    fireEvent.click(screen.getByRole('button', { name: '清理孤儿…' }));
    const dlg = await screen.findByRole('dialog', { name: '清理孤儿 worktree · 预演' });
    expect(api.calls.filter((c) => c.method === 'POST').map((c) => c.body)).toEqual([
      { dry_run: true },
    ]);
    expect(
      within(dlg).getByText('agent-hub/.claude/worktrees/hub-design-copy'),
    ).toBeInTheDocument();
    expect(dlg).toHaveTextContent('94 MB');
    fireEvent.click(within(dlg).getByRole('button', { name: '确认删除 1 个' }));
    await screen.findByText('删掉了 1 个孤儿 worktree。分支都保留。');
    expect(api.calls.filter((c) => c.method === 'POST').map((c) => c.body)).toEqual([
      { dry_run: true },
      { dry_run: false },
    ]);
    await waitFor(() =>
      expect(screen.queryByText('agent-hub/.claude/worktrees/hub-design-copy')).toBeNull(),
    );
  });

  it('delete asks first and sends confirm (body and query); open uses the workspace id', async () => {
    const api = stubApi({
      'GET /api/v2/worktrees': { worktrees: [live, orphan] },
      'DELETE /api/v2/workspaces/w_r_hub12a': { ok: true, deleted: true, repos: [] },
      'POST /api/v2/workspaces/w_r_hub12a/open': ({ body }) => ({
        ok: true,
        opened: (body as { app: string }).app,
        dir: '/d',
      }),
    });
    renderUi(<WorktreesView />);
    await screen.findByText('agent-hub/.claude/worktrees/hub-hub-12-actions');
    expect(screen.getAllByRole('button', { name: '终端' })[1]).toBeDisabled(); // orphan: no run to open
    fireEvent.click(screen.getAllByRole('button', { name: '终端' })[0]!);
    await screen.findByText('已打开 /d');
    expect(api.calls.find((c) => c.url.endsWith('/open'))!.body).toEqual({ app: 'terminal' });
    expect(screen.getByRole('link', { name: '打开' })).toHaveAttribute(
      'href',
      '/worktrees/view?wid=w_r_hub12a',
    );
    fireEvent.click(screen.getByRole('button', { name: '删除' }));
    const dlg = await screen.findByRole('dialog', { name: '删除这个工作区？' });
    expect(api.calls.some((c) => c.method === 'DELETE')).toBe(false);
    fireEvent.click(within(dlg).getByRole('switch'));
    fireEvent.click(within(dlg).getByRole('button', { name: '删除' }));
    await screen.findByText('工作区已删除');
    const d = api.calls.find((c) => c.method === 'DELETE')!;
    expect(d.url).toBe('/api/v2/workspaces/w_r_hub12a?confirm=1&force=1');
    expect(d.body).toEqual({ confirm: 1, force: 1 });
  });
});
