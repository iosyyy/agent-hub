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
        kept: [{ ...orphan, note: 'has uncommitted changes' }],
      }),
    ).toBe('Deleted 1 orphan worktrees; kept 1 (has uncommitted changes). Branches are all kept.');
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
    expect(container.querySelector('.title')).toHaveTextContent('Worktree2 · total 496 MB1 orphans');
    expect(container.querySelector('.wtr.orph')).toHaveTextContent('orphan');
    fireEvent.click(screen.getByRole('button', { name: 'Clean up orphans…' }));
    const dlg = await screen.findByRole('dialog', { name: 'Clean up orphan worktrees · dry run' });
    expect(api.calls.filter((c) => c.method === 'POST').map((c) => c.body)).toEqual([
      { dry_run: true },
    ]);
    expect(
      within(dlg).getByText('agent-hub/.claude/worktrees/hub-design-copy'),
    ).toBeInTheDocument();
    expect(dlg).toHaveTextContent('94 MB');
    fireEvent.click(within(dlg).getByRole('button', { name: 'Confirm deleting 1' }));
    await screen.findByText('Deleted 1 orphan worktrees. Branches are all kept.');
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
    expect(screen.getAllByRole('button', { name: 'Terminal' })[1]).toBeDisabled(); // orphan: no run to open
    fireEvent.click(screen.getAllByRole('button', { name: 'Terminal' })[0]!);
    await screen.findByText('Opened /d');
    expect(api.calls.find((c) => c.url.endsWith('/open'))!.body).toEqual({ app: 'terminal' });
    expect(screen.getByRole('link', { name: 'Open' })).toHaveAttribute(
      'href',
      '/worktrees/view?wid=w_r_hub12a',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    const dlg = await screen.findByRole('dialog', { name: 'Delete this workspace?' });
    expect(api.calls.some((c) => c.method === 'DELETE')).toBe(false);
    fireEvent.click(within(dlg).getByRole('switch'));
    fireEvent.click(within(dlg).getByRole('button', { name: 'Delete' }));
    await screen.findByText('Workspace deleted');
    const d = api.calls.find((c) => c.method === 'DELETE')!;
    expect(d.url).toBe('/api/v2/workspaces/w_r_hub12a?confirm=1&force=1');
    expect(d.body).toEqual({ confirm: 1, force: 1 });
  });
});
