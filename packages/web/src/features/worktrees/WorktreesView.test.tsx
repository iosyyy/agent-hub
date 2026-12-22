import { fireEvent, screen, waitFor, within } from '@testing-library/react';

import { renderUi, stubApi } from '../workspace-tabs/test-utils';
import type { CleanupReply, WorktreeList, WorktreeRow } from './types';
import {
  byAge,
  cleanupResult,
  rowSize,
  shown,
  skipReason,
  splitPath,
  stateHint,
  stateLabel,
  summary,
  totalSize,
  usedText,
  whoText,
} from './worktrees';
import { WorktreesView } from './WorktreesView';

const push = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ push }) }));
vi.mock('@agent-hub/ui/lib/material', () => ({ useMaterial: (on: boolean) => on }));

const row = (short: string, extra: Partial<WorktreeRow> = {}): WorktreeRow => ({
  path: `/Users/me/code/${short}`,
  short,
  repo: 'acme-backend',
  repo_path: '/Users/me/code/acme-backend',
  branch: 'claude/x',
  maker: 'claude',
  issue_id: null,
  task: '',
  wid: null,
  state: 'cleanable',
  reason: '',
  dirty: 0,
  unpushed: 0,
  size_kb: 1024,
  size_pending: false,
  ...extra,
});
const clean = row('acme-backend/.claude/worktrees/quiet-fox-91', {
  task: 'ACME-48',
  issue_id: 'i_48',
  wid: 'w_fox',
  size_kb: 1992295,
});
const dirty = row('acme-h5/.claude/worktrees/welcome-fix', {
  task: 'ACME-47',
  state: 'dirty',
  dirty: 3,
  size_kb: 2516582,
});
const other = row('trees/side-a', {
  path: '/Users/me/trees/side-a',
  maker: 'antigravity',
  size_kb: 1153434,
});
const busy = row('agent-hub-wt/r1-board', {
  task: 'HUB-1',
  state: 'in_use',
  reason: 'session',
  size_kb: 317440,
});
const hub = row('acme-backend/.claude/worktrees/hub-task-9d8d', {
  maker: 'hub',
  task: 'ACME-45',
  size_kb: 43008,
});
const ahead = row('codex/ab12/acme-h5', {
  maker: 'codex',
  state: 'unpushed',
  unpushed: 2,
  size_kb: null,
  size_pending: true,
});
const recent = row('elsewhere/side', {
  maker: 'other',
  state: 'keep',
  reason: 'recent',
  size_kb: null,
});
const ALL = [clean, dirty, other, busy, hub, ahead, recent];

const list = (worktrees: WorktreeRow[], extra: Partial<WorktreeList> = {}): WorktreeList => ({
  worktrees,
  scanning: false,
  scanned_at: 1,
  took_ms: 20,
  sizes_pending: worktrees.filter((w) => w.size_pending).length,
  error: '',
  ...extra,
});
const reply = (extra: Partial<CleanupReply>): CleanupReply => ({
  ok: true,
  dry_run: true,
  would_remove: [],
  removed: [],
  skipped: [],
  freed_kb: 0,
  ...extra,
});

describe('worktrees helpers', () => {
  it('summary: totals, reclaimable size, counts per maker and per filter', () => {
    const s = summary(ALL);
    expect(s.count).toBe(7);
    expect(s.makers).toEqual({ hub: 1, claude: 3, antigravity: 1, codex: 1, other: 1 });
    expect(s.filters).toEqual({ all: 7, cleanable: 3, idle: 0, dirty: 1, in_use: 1 });
    expect(s.cleanableKb).toBe(1992295 + 1153434 + 43008);
    expect(s.partial).toBe(true); // one size is still being measured
    expect(totalSize(s.cleanableKb, false)).toBe('3.0 GB');
    expect(totalSize(1024, true)).toBe('1 MB+');
    expect(shown(ALL, 'dirty')).toEqual([dirty]);
    expect(shown(ALL, 'all')).toHaveLength(7);
  });

  it('bands by last use, the 30-day filter, sorting, and what a long unused one says', () => {
    const now = 1_800_000_000;
    const at = (days: number, over: Partial<WorktreeRow> = {}) =>
      ({ ...clean, path: `/w/d${days}`, touched_at: now - days * 86400, size_kb: 1000 + days, size_pending: false, ...over }) as WorktreeRow;
    const old = at(45, { reason: 'idle', unpushed: 3, branch: 'feat/coupon' });
    const rows = [at(1, { state: 'keep', reason: 'recent' }), at(12), old, at(120, { state: 'dirty', dirty: 2 })];
    expect(byAge(rows, now).map((r) => [r.age, r.count, r.kb, r.canKb, r.can])).toEqual([
      ['90', 1, 1120, 0, []],
      ['30', 1, 1045, 1045, ['/w/d45']],
      ['7', 1, 1012, 1012, ['/w/d12']],
      ['0', 1, 1001, 0, []],
    ]);
    const names = (list: WorktreeRow[]) => list.map((w) => w.path);
    expect(names(shown(rows, 'idle', null, 'state', now))).toEqual(['/w/d45', '/w/d120']);
    expect(names(shown(rows, 'all', '90', 'state', now))).toEqual(['/w/d120']);
    expect(names(shown(rows, 'all', null, 'used', now))).toEqual(['/w/d120', '/w/d45', '/w/d12', '/w/d1']);
    expect(names(shown(rows, 'all', null, 'size', now))[0]).toBe('/w/d120');
    expect([usedText(at(0.2), now), usedText(at(1), now), usedText(old, now), usedText({ touched_at: 0 }, now)]).toEqual([
      'today', '1 day ago', '45 days ago', '—',
    ]);
    // the clean-up keeps the branch, and the unpushed commits on it
    expect(stateHint(old)).toBe('3 unpushed commits stay on the local branch feat/coupon');
    expect(stateHint(at(45, { reason: 'idle', unpushed: 0 }))).toBe('Unused for 30 days, nothing uncommitted. Its branch stays');
  });

  it('labels, hints, sizes and the split path', () => {
    expect(ALL.map(stateLabel)).toEqual([
      'Can clean up',
      'Has uncommitted changes',
      'Can clean up',
      'In use',
      'Can clean up',
      'Has unpushed commits',
      'Under 7 days',
    ]);
    expect(stateLabel(row('x', { state: 'keep', reason: 'task_open' }))).toBe('Task open');
    expect(stateLabel(row('x', { state: 'keep', reason: 'unchecked' }))).toBe('Not checked');
    expect(stateHint(dirty)).toBe('3 files not committed');
    expect(stateHint(ahead)).toBe('2 commits on no remote or default branch');
    expect(stateHint(busy)).toBe('A session is working in it');
    expect(stateHint(row('x', { state: 'in_use', reason: 'hub' }))).toBe(
      'Agent Hub itself runs from here',
    );
    expect(skipReason({ ...clean, why: 'gone' })).toBe('No longer a worktree');
    expect(skipReason({ ...clean, why: 'failed', note: 'fatal: no' })).toBe(
      'git refused: fatal: no',
    );
    expect(skipReason({ ...dirty, why: 'dirty' })).toBe(
      'Has uncommitted changes · 3 files not committed',
    );
    expect([rowSize(clean), rowSize(ahead), rowSize(recent)]).toEqual(['1.9 GB', '…', '—']);
    expect(whoText(clean)).toBe('Claude · ACME-48');
    expect(whoText(hub)).toBe('Agent Hub · ACME-45');
    expect(whoText(recent)).toBe('Other');
    expect(splitPath('acme-backend/.claude/worktrees/quiet-fox-91')).toEqual([
      'acme-backend/.claude/worktrees',
      '/quiet-fox-91',
    ]);
    expect(splitPath('solo')).toEqual(['', 'solo']);
  });

  it('cleanupResult says what went, how much it freed and what stayed', () => {
    expect(cleanupResult(reply({ dry_run: false, removed: [clean], freed_kb: 2048 }))).toBe(
      'Removed 1 worktree, freed 2 MB',
    );
    expect(
      cleanupResult(
        reply({
          dry_run: false,
          removed: [clean, hub],
          freed_kb: 2048,
          skipped: [{ ...dirty, why: 'dirty' }],
        }),
      ),
    ).toBe('Removed 2 worktrees, freed 2 MB; skipped 1');
  });
});

describe.each(['board-v2', 'material3'] as const)('WorktreesView · %s', (skin) => {
  afterEach(() => {
    vi.unstubAllGlobals();
    push.mockReset();
  });

  it('lists every maker with its task, size and state; tiles and chips count them', async () => {
    stubApi({ 'GET /api/v2/worktrees': list(ALL) });
    const { container } = renderUi(<WorktreesView />, skin);
    await screen.findByTitle(/quiet-fox-91/);
    expect([...container.querySelectorAll('.stats-c')].map((x) => [...x.children].map((c) => c.textContent))).toEqual([
      ['Can clean up', '3.0 GB+', '3 worktrees'],
      ['Unused for 30 days', '0 KB+', '0 worktrees'],
      ['Total', '5.7 GB+', '7 worktrees'],
      ['Has uncommitted changes', '1', 'Never cleaned up'],
    ]);
    const rows = [...container.querySelectorAll('.wt-row:not(.hd)')];
    expect(rows).toHaveLength(7);
    expect(rows[0]).toHaveTextContent(
      'acme-backend/.claude/worktrees/quiet-fox-91Claude · ACME-48—1.9 GBCan clean up',
    );
    expect(rows[3]).toHaveTextContent('Claude · ACME-47—2.4 GBHas uncommitted changes');
    expect(rows[4]).toHaveTextContent('Claude · HUB-1—310 MBIn use');
    expect(rows[5]).toHaveTextContent('Codex—…Has unpushed commits');
    // "Clean up" only on rows that can be cleaned up
    expect(rows.map((r) => within(r as HTMLElement).queryAllByText('Clean up').length)).toEqual([
      1, 1, 1, 0, 0, 0, 0, // and those rows are on top
    ]);
    expect(
      screen.getByText('Clean up selected…').closest('button, md-filled-button'),
    ).toHaveAttribute('disabled');
    if (skin === 'board-v2') {
      expect(screen.getAllByRole('button', { pressed: true }).map((b) => b.textContent)).toEqual([
        'All 7',
      ]);
      fireEvent.click(screen.getByRole('button', { name: 'In use 1' }));
      expect(container.querySelectorAll('.wt-row:not(.hd)')).toHaveLength(1);
      fireEvent.click(screen.getByRole('button', { name: 'Has uncommitted changes 1' }));
      expect(container.querySelector('.wt-row:not(.hd)')).toHaveTextContent('welcome-fix');
      fireEvent.click(screen.getByRole('button', { name: 'Can clean up 3' }));
      expect(container.querySelectorAll('.wt-row:not(.hd)')).toHaveLength(3);
    } else {
      expect(
        [...container.querySelectorAll('md-filter-chip')].map((c) => c.getAttribute('label')),
      ).toEqual([
        'All 7', 'Can clean up 3', 'Unused for 30 days 0', 'Has uncommitted changes 1', 'In use 1',
      ]);
    }
  });

  it('clean up selected: a dry run first, other tools under their own heading, removal only on confirm', async () => {
    let rows = ALL;
    const api = stubApi({
      'GET /api/v2/worktrees': () => list(rows),
      'POST /api/v2/worktrees/cleanup': ({ body }) => {
        const b = body as { paths: string[]; dry_run: boolean; confirm?: boolean };
        if (b.dry_run)
          return reply({
            would_remove: [clean, hub],
            skipped: [{ ...dirty, why: 'dirty' }],
            freed_kb: (clean.size_kb ?? 0) + (hub.size_kb ?? 0),
          });
        rows = ALL.filter((w) => !b.paths.includes(w.path));
        return reply({ dry_run: false, removed: [clean, hub], freed_kb: 2035303 });
      },
    });
    const { container } = renderUi(<WorktreesView />, skin);
    await screen.findByTitle(/quiet-fox-91/);
    for (const w of [clean, dirty, hub])
      fireEvent.click(screen.getByRole('checkbox', { name: `Select ${w.short}` }));
    fireEvent.click(screen.getByText('Clean up selected…'));
    await waitFor(() =>
      expect(container.querySelector('.wt-dry')).toHaveTextContent(
        'Dry run: removes 2, frees 1.9 GB. Branches stay',
      ),
    );
    const posts = () => api.calls.filter((c) => c.method === 'POST').map((c) => c.body);
    expect(posts()).toEqual([{ paths: [clean.path, dirty.path, hub.path], dry_run: true }]);
    const sec = (name: string) => container.querySelector(`.wt-sec[aria-label="${name}"]`);
    expect(sec('Made by Agent Hub')).toHaveTextContent('hub-task-9d8d42 MB');
    expect(sec('Made by other tools')).toHaveTextContent('quiet-fox-91Claude1.9 GB');
    expect(sec('Skipped')).toHaveTextContent(
      'welcome-fixHas uncommitted changes · 3 files not committed',
    );
    expect(rows).toHaveLength(7); // nothing removed yet
    fireEvent.click(screen.getByText('Clean up 2'));
    await screen.findByText('Removed 2 worktrees, freed 1.9 GB');
    expect(posts()[1]).toEqual({ paths: [clean.path, hub.path], dry_run: false, confirm: true });
    await waitFor(() => expect(container.querySelectorAll('.wt-row:not(.hd)')).toHaveLength(5));
  });

  it('select all takes only what can be cleaned up; requests go in batches; ignored files are named first', async () => {
    const many = Array.from({ length: 12 }, (_, n) => ({ ...clean, path: `/w/c${n}`, short: `w/c${n}` }));
    const api = stubApi({
      'GET /api/v2/worktrees': list([dirty, ...many]),
      'POST /api/v2/worktrees/cleanup': ({ body }) => {
        const { paths } = body as { paths: string[] };
        return reply({
          would_remove: many
            .filter((w) => paths.includes(w.path))
            .map((w) => (w.path === '/w/c11' ? { ...w, local: ['.env', 'notes/'], local_count: 5 } : { ...w, local: [] })),
          freed_kb: paths.length,
        });
      },
    });
    const { container } = renderUi(<WorktreesView />, skin);
    await screen.findByTitle(/^\/w\/c0/);
    // what can be cleaned up is on top
    expect(container.querySelector('.wt-row:not(.hd)')).toHaveTextContent('w/c0');
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select all that can be cleaned up (12)' }));
    expect(screen.getByRole('checkbox', { name: `Select ${dirty.short}` })).not.toBeChecked();
    fireEvent.click(screen.getByText('Clean up selected…'));
    await screen.findByText('Clean up 12');
    const sent = api.calls.filter((c) => c.method === 'POST').map((c) => (c.body as { paths: string[] }).paths.length);
    expect(sent).toEqual([10, 2]);
    expect(container.querySelector('.wt-risk')).toHaveTextContent('1 of them hold ignored files that go too');
    expect(container.querySelector('.wt-it')).toHaveTextContent('Also deletes ignored files: .env, notes/ 3 more');
  });

  it("a row's own Clean up also starts with the dry run; cancel removes nothing", async () => {
    const api = stubApi({
      'GET /api/v2/worktrees': list([other, dirty]),
      'POST /api/v2/worktrees/cleanup': reply({
        would_remove: [other],
        freed_kb: other.size_kb ?? 0,
      }),
    });
    const { container } = renderUi(<WorktreesView />, skin);
    await screen.findByTitle(/side-a/);
    fireEvent.click(screen.getByText('Clean up'));
    await waitFor(() =>
      expect(container.querySelector('.wt-sec')).toHaveTextContent('Made by other tools 1'),
    );
    expect(container.querySelector('.wt-sec')).toHaveTextContent('trees/side-aAntigravity1.1 GB');
    fireEvent.click(screen.getByText('Cancel'));
    expect(api.calls.filter((c) => c.method === 'POST').map((c) => c.body)).toEqual([
      { paths: [other.path], dry_run: true },
    ]);
  });

  it('a dry run with nothing to remove cannot be confirmed', async () => {
    stubApi({
      'GET /api/v2/worktrees': list([dirty]),
      'POST /api/v2/worktrees/cleanup': reply({ skipped: [{ ...dirty, why: 'dirty' }] }),
    });
    const { container } = renderUi(<WorktreesView />, skin);
    await screen.findByTitle(/welcome-fix/);
    fireEvent.click(screen.getByRole('checkbox', { name: `Select ${dirty.short}` }));
    fireEvent.click(screen.getByText('Clean up selected…'));
    await waitFor(() =>
      expect(container.querySelector('.wt-dry')).toHaveTextContent(
        'Dry run: nothing can be removed',
      ),
    );
    expect(screen.getByText('Clean up 0').closest('button, md-outlined-button')).toHaveAttribute(
      'disabled',
    );
  });

  it('refresh asks for a new scan; a scan under way shows and is polled', async () => {
    let n = 0;
    const api = stubApi({
      'GET /api/v2/worktrees': () => list(n++ ? [clean] : [], { scanning: !n || n === 1 }),
      'GET /api/v2/worktrees?refresh=1': list([clean, hub], { scanning: false }),
    });
    const { container } = renderUi(<WorktreesView />, skin);
    await screen.findByText('Scanning worktrees…');
    await screen.findByTitle(/quiet-fox-91/, undefined, { timeout: 4000 }); // polled while scanning
    expect(screen.queryByText('Scanning…')).toBeNull();
    fireEvent.click(screen.getByText('Refresh'));
    await waitFor(() => expect(container.querySelectorAll('.wt-row:not(.hd)')).toHaveLength(2));
    expect(api.calls.some((c) => c.url === '/api/v2/worktrees?refresh=1')).toBe(true);
  });

  it('empty and failed states', async () => {
    stubApi({ 'GET /api/v2/worktrees': list([], { error: 'RuntimeError: disk on fire' }) });
    renderUi(<WorktreesView />, skin);
    await screen.findByText('No worktrees yet');
    expect(screen.getByRole('alert')).toHaveTextContent('Scan problem: RuntimeError: disk on fire');
  });
});

describe('WorktreesView · open', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    push.mockReset();
  });

  it('Open offers the workspace page (when a session works in it), editor, terminal and Finder', async () => {
    const api = stubApi({
      'GET /api/v2/worktrees': list([clean, other]),
      'POST /api/v2/worktrees/open': ({ body }) => ({
        ok: true,
        opened: (body as { app: string }).app,
        dir: '/d',
      }),
    });
    renderUi(<WorktreesView />);
    await screen.findByTitle(/quiet-fox-91/);
    const opens = screen.getAllByRole('button', { name: 'Open' });
    fireEvent.click(opens[1]!);
    let menu = screen.getByRole('menu', { name: 'Open trees/side-a' });
    expect(
      within(menu)
        .getAllByRole('menuitem')
        .map((x) => x.textContent),
    ).toEqual(['Editor', 'Terminal', 'Finder']);
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Terminal' }));
    await screen.findByText('Opened /d');
    expect(api.calls.find((c) => c.url.endsWith('/open'))!.body).toEqual({
      path: other.path,
      app: 'terminal',
    });
    expect(screen.queryByRole('menu')).toBeNull();
    fireEvent.click(opens[0]!);
    menu = screen.getByRole('menu', { name: `Open ${clean.short}` });
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Workspace' }));
    expect(push).toHaveBeenCalledWith('/worktrees/view?wid=w_fox');
  });
});
