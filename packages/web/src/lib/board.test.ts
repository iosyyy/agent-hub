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

  it('filters by repo, 只看等我的, archived and text', () => {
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

  it('shows 已完成 from the last 24 hours of the server clock unless asked', () => {
    const done = b.issues.filter((i) => i.column === 'done');
    const { shown, hidden } = splitDone(done, b.now, false);
    expect(shown.length + hidden).toBe(done.length);
    expect(splitDone(done, b.now, true).hidden).toBe(0);
  });

  it('CI state', () => {
    expect(ciOf({ ci: { fail: 2 } }).text).toBe('CI 失败 2 项');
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
    expect(projectName(p('LT-07', 'LT-07 系统撤掉的退款单仍是 PENDING'))).toBe(
      'LT-07 系统撤掉的退款单仍是 PENDING',
    );
    expect(projectName(p('SHOP-033', 'shop-033：EUR 价格变 USD'))).toBe('shop-033：EUR 价格变 USD');
    expect(projectName(p('ACME-1949', 'V3 上线'))).toBe('ACME-1949 V3 上线');
    expect(projectName(undefined)).toBe('未归类');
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
    expect(spaceMark({ key: 'MISC', name: '其他' })).toBe('其他');
    expect(spaceCrumb(withSpaces, 'HUB')).toBe('Agent Hub');
    expect(spaceCrumb(withSpaces, '')).toBe('全部项目');
  });
});

describe('unnamed requirements', () => {
  it('show 未命名需求 until named (with the ticket key when there is one)', async () => {
    const { projectName, projectUnnamed } = await import('./board');
    const p = (title: string, key = '') =>
      ({ id: 'p_1', key, title }) as Parameters<typeof projectName>[0];
    expect(projectName(p(''))).toBe('未命名需求');
    expect(projectUnnamed(p('  '))).toBe(true);
    expect(projectName(p('', 'ACME-7'))).toBe('ACME-7 未命名需求');
    expect(projectName(p('看板', 'ACME-7'))).toBe('ACME-7 看板');
    expect(projectUnnamed(p('看板'))).toBe(false);
    expect(projectName(undefined)).toBe('未归类');
  });
});
