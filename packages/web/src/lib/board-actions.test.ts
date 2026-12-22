import { fixtureBoard } from './api';
import {
  descendants,
  EMPTY_FILTERS,
  filterIssues,
  groupIssues,
  issueApprovals,
  issueRunRequests,
  prioRank,
  shiftColumn,
  sortIssues,
  withColumn,
} from './board';

const b = fixtureBoard();

describe('priority / tag filters', () => {
  it('filters by priority, unset priority and tag', () => {
    const urgent = filterIssues(b, b.issues, { ...EMPTY_FILTERS, prio: 'urgent' });
    expect(urgent.map((i) => i.id).sort()).toEqual(['i_be3150', 'i_local_0f0f0f0f']);
    expect(
      filterIssues(b, b.issues, { ...EMPTY_FILTERS, prio: 'none' }).every((i) => !i.priority),
    ).toBe(true);
    expect(
      filterIssues(b, b.issues, { ...EMPTY_FILTERS, tag: 't_design' }).every((i) =>
        i.tags?.includes('t_design'),
      ),
    ).toBe(true);
  });
  it('the text filter also matches tag names', () => {
    expect(filterIssues(b, b.issues, { ...EMPTY_FILTERS, q: 'Regression' }).map((i) => i.id)).toEqual([
      'i_hub14',
    ]);
  });
});

describe('sort and group', () => {
  it('sorts by priority (unset last) and reverses with desc', () => {
    const s = sortIssues(b, b.issues, 'priority', false);
    expect(prioRank(s[0]!.priority)).toBe(0);
    expect(s.at(-1)!.priority ?? null).toBeNull();
    expect(sortIssues(b, b.issues, 'priority', true)[0]!.priority ?? null).toBeNull();
  });
  it('sorts by the ID a row shows (space-seq, else the ticket key), numbers in order, rows without one last', () => {
    const x = structuredClone(b);
    const [p, q, r, z] = x.issues;
    Object.assign(p!, { key: '', space: 'HUB', seq: 12 });
    Object.assign(q!, { key: '', space: 'HUB', seq: 2 });
    Object.assign(r!, { key: 'ACME-7', space: undefined, seq: undefined });
    Object.assign(z!, { key: '', space: undefined, seq: undefined, num: 0 });
    const ids = sortIssues(x, [p!, q!, r!, z!], 'key', false).map((i) => i.id);
    expect(ids).toEqual([r!.id, q!.id, p!.id, z!.id]);
  });
  it('default order is column, then priority', () => {
    const s = sortIssues(b, b.issues, '', false);
    expect(s[0]!.column).toBe('todo');
    expect(s[0]!.id).toBe('i_hub14'); // high before medium
  });
  it('groups by column (non-empty, board order) and by requirement (Unsorted last)', () => {
    expect(groupIssues(b, b.issues, '').map((g) => g.key)).toEqual([
      'todo',
      'attention',
      'running',
      'review',
      'done',
    ]);
    const byP = groupIssues(b, b.issues, 'project');
    expect(byP.at(-1)!.label).toBe('Unsorted');
    expect(byP.reduce((n, g) => n + g.items.length, 0)).toBe(b.issues.length);
    expect(groupIssues(b, b.issues, 'none')).toHaveLength(1);
  });
});

describe('columns, approvals, tree', () => {
  it('shiftColumn stops at the edges', () => {
    expect(shiftColumn('todo', -1)).toBeNull();
    expect(shiftColumn('todo', 1)).toBe('attention');
    expect(shiftColumn('done', 1)).toBeNull();
  });
  it('withColumn marks the column as manual', () => {
    const nb = withColumn(b, 'i_hub14', 'done');
    expect(nb.issues.find((i) => i.id === 'i_hub14')).toMatchObject({
      column: 'done',
      column_source: 'manual',
    });
    expect(b.issues.find((i) => i.id === 'i_hub14')!.column).toBe('todo');
  });
  it('finds pending approvals and run requests', () => {
    const i = b.issues.find((x) => x.id === 'i_local_0f0f0f0f')!;
    expect(issueApprovals(b, i).map((a) => a.id)).toEqual(['ap_1']);
    const { approvals: _drop, ...noOwn } = i as typeof i & { approvals?: unknown };
    void _drop;
    expect(issueApprovals(b, noOwn as typeof i).map((a) => a.id)).toEqual(['ap_1']); // via run id on the board list
    expect(
      issueRunRequests(b.issues.find((x) => x.id === 'i_codex_ckb')!).map((r) => r.id),
    ).toEqual(['rq_1']);
  });
  it('descendants walks children of children', () => {
    expect([...descendants(b, 'i_hub12')].sort()).toEqual(['i_hub_design', 'i_hub_disc']);
  });
});
