import { fixtureBoard } from './api';
import {
  ciOf,
  EMPTY_FILTERS,
  filterIssues,
  isAutoMember,
  issueByRef,
  issueHasAgent,
  repoFacets,
  spaceCrumb,
  spaceMark,
  splitDone,
} from './board';

const b = fixtureBoard();

describe('board helpers', () => {
  it("finds the task page's issue by id, by its task ID in any case, by ticket key or an older ID", () => {
    const x = structuredClone(b);
    const i = x.issues.find((v) => v.id === 'i_hub12')!;
    Object.assign(i, { space: 'HUB', seq: 1, space_aliases: ['SHOP-9'] });
    expect(issueByRef(x, 'i_hub12')?.id).toBe('i_hub12');
    expect(issueByRef(x, 'HUB-1')?.id).toBe('i_hub12');
    expect(issueByRef(x, ' hub-1 ')?.id).toBe('i_hub12');
    expect(issueByRef(x, 'shop-9')?.id).toBe('i_hub12');
    expect(issueByRef(x, 'NOPE-1')).toBeUndefined();
    expect(issueByRef(x, '')).toBeUndefined();
  });

  it('filters by repo, Only mine to handle, archived and text', () => {
    const all = filterIssues(b, b.issues, EMPTY_FILTERS);
    expect(all.every((i) => !i.archived)).toBe(true);
    expect(
      filterIssues(b, b.issues, { ...EMPTY_FILTERS, repo: 'h5' }).every((i) => i.repo === 'h5'),
    ).toBe(true);
    expect(
      filterIssues(b, b.issues, { ...EMPTY_FILTERS, mine: true }).every(
        (i) => i.column === 'attention' || i.ci_red,
      ),
    ).toBe(true);
    expect(
      filterIssues(b, b.issues, { ...EMPTY_FILTERS, q: 'merge queue' }).map((i) => i.id),
    ).toContain('i_local_0f0f0f0f');
  });

  it('shows Done from the last 24 hours of the server clock unless asked', () => {
    const done = b.issues.filter((i) => i.column === 'done');
    const { shown, hidden } = splitDone(done, b.now, false);
    expect(shown.length + hidden).toBe(done.length);
    expect(splitDone(done, b.now, true).hidden).toBe(0);
  });

  it('CI state', () => {
    expect(ciOf({ ci: { fail: 2 } }).text).toBe('CI: 2 failed');
    expect(ciOf({ ci: { pending: 1 } }).tone).toBe('warn');
    expect(ciOf({ ci: { pass: 7 } }).tone).toBe('ok');
  });

  it('repo facets count live issues', () => {
    const f = new Map(repoFacets(b.issues));
    expect(f.get('h5')).toBeGreaterThan(0);
  });

  it('an issue grouped by its own ticket is not "auto"', () => {
    const own = b.issues.find(
      (i) =>
        i.membership.source === 'ticket' &&
        !i.membership.locked &&
        i.key &&
        b.projects.find((p) => p.id === i.project_id)?.key === i.key,
    );
    expect(own).toBeDefined();
    expect(isAutoMember(b, own!)).toBe(false);
    const byRule = b.issues.find((i) => i.id === 'i_acme1532');
    if (byRule && byRule.membership.source !== 'ticket') expect(isAutoMember(b, byRule)).toBe(true);
  });

  it('filters by agent tier (the design B avatars): a run of that profile or a conversation of that model', () => {
    const opus = filterIssues(b, b.issues, { ...EMPTY_FILTERS, agent: 'opus' });
    expect(opus.map((i) => i.id)).toContain('i_hub12');
    expect(opus.every((i) => issueHasAgent(i, 'opus'))).toBe(true);
    const codex = filterIssues(b, b.issues, { ...EMPTY_FILTERS, agent: 'codex' }).map((i) => i.id);
    expect(codex).toContain('i_codex_ckb');
    expect(codex).toContain('i_hub12'); // also has a Codex conversation
    expect(codex).not.toContain('i_local_0f0f0f0f'); // Sonnet only
    const hub = {
      ...b.issues[0]!,
      workspaces: [{ ...b.issues[0]!.workspaces[0]!, model: '', run: { profile: 'sonnet' } }],
    } as never;
    expect(issueHasAgent(hub, 'sonnet')).toBe(true);
  });
});

describe('projectName', () => {
  it('puts the key before the title once, not twice', async () => {
    const { projectName } = await import('./board');
    const p = (key: string, title: string) =>
      ({ id: 'p', key, title }) as Parameters<typeof projectName>[0];
    expect(projectName(p('LT-07', 'LT-07 refunds cancelled by the system stay PENDING'))).toBe(
      'LT-07 refunds cancelled by the system stay PENDING',
    );
    expect(projectName(p('SHOP-033', 'shop-033: EUR prices turn into USD'))).toBe('shop-033: EUR prices turn into USD');
    expect(projectName(p('ACME-1949', 'V3 release'))).toBe('ACME-1949 V3 release');
    expect(projectName(undefined)).toBe('Unsorted');
  });
});

describe('spaces (project switcher)', () => {
  const b = fixtureBoard();
  const withSpaces = {
    ...b,
    spaces: [
      { key: 'HUB', name: 'Agent Hub', color: '#6cc3e0', issue_count: 1, waiting: 0, running: 0 },
    ],
    issues: b.issues.map((i, n) => ({ ...i, space: n === 0 ? 'HUB' : 'SHOP' })),
  };
  it('filters by space; empty = every space', () => {
    expect(
      filterIssues(withSpaces, withSpaces.issues, {
        ...EMPTY_FILTERS,
        space: 'HUB',
        archived: true,
      }).map((i) => i.id),
    ).toEqual([withSpaces.issues[0]!.id]);
    expect(
      filterIssues(withSpaces, withSpaces.issues, { ...EMPTY_FILTERS, archived: true }),
    ).toHaveLength(withSpaces.issues.length);
  });
  it('marks and crumbs', () => {
    expect(spaceMark({ key: 'SHOP', name: 'Shop' })).toBe('SH');
    expect(spaceMark({ key: 'LAB', name: 'Labs' })).toBe('LA');
    expect(spaceMark({ key: 'MISC', name: 'Прочее' })).toBe('Пр');
    expect(spaceCrumb(withSpaces, 'HUB')).toBe('Agent Hub');
    expect(spaceCrumb(withSpaces, '')).toBe('All projects');
  });
});

describe('unnamed requirements', () => {
  it('show Untitled requirement until named (with the ticket key when there is one)', async () => {
    const { projectName, projectUnnamed } = await import('./board');
    const p = (title: string, key = '') =>
      ({ id: 'p_1', key, title }) as Parameters<typeof projectName>[0];
    expect(projectName(p(''))).toBe('Untitled requirement');
    expect(projectUnnamed(p('  '))).toBe(true);
    expect(projectName(p('', 'ACME-7'))).toBe('ACME-7 Untitled requirement');
    expect(projectName(p('Board', 'ACME-7'))).toBe('ACME-7 Board');
    expect(projectUnnamed(p('Board'))).toBe(false);
    expect(projectName(undefined)).toBe('Unsorted');
  });
});

describe('Only in progress', () => {
  it('keeps every task of a requirement that has one in progress, and drops requirements that are all done', () => {
    const b = fixtureBoard();
    const f = { ...EMPTY_FILTERS, active: true, older: true };
    const kept = filterIssues(b, b.issues, f);
    const live = new Set(b.issues.filter((i) => i.column === 'running' && i.project_id).map((i) => i.project_id));
    expect(kept.length).toBeGreaterThan(0);
    for (const i of kept) {
      if (i.project_id) expect(live.has(i.project_id)).toBe(true);
      else expect(i.column).toBe('running');
    }
    // A done task inside a live requirement stays; a requirement with nothing running is gone.
    const doneInLive = b.issues.filter((i) => !i.archived && i.column === 'done' && i.project_id && live.has(i.project_id));
    for (const i of doneInLive) expect(kept).toContain(i);
    const deadReq = b.issues.find((i) => i.project_id && !live.has(i.project_id));
    if (deadReq) expect(kept).not.toContain(deadReq);
  });
});

describe('Only in progress, archived tasks', () => {
  it('an archived task in progress does not keep a requirement whose shown tasks are all done', () => {
    const b = fixtureBoard();
    const req = b.issues.find((i) => i.project_id && i.column === 'done')!;
    const ghost = { ...req, id: 'ghost', column: 'running' as const, archived: true };
    const peers = b.issues.filter((i) => i.project_id === req.project_id && i.id !== req.id).map((i) => ({ ...i, column: 'done' as const }));
    const list = [req, ...peers, ghost];
    expect(filterIssues(b, list, { ...EMPTY_FILTERS, active: true })).toEqual([]);
  });
});
