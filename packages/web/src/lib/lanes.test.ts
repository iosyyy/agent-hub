import { fixtureBoard } from './api';
import { EMPTY_FILTERS, filterIssues } from './board';
import {
  buildLanes,
  buildParentLanes,
  INBOX_COLOR,
  INBOX_LANE,
  NO_PARENT_LANE,
  parseFolded,
  toggleFolded,
} from './lanes';

const b = fixtureBoard();
const live = filterIssues(b, b.issues, EMPTY_FILTERS);

describe('board lanes (design B)', () => {
  it('one lane per requirement with cards in the filtered list, plus Unsorted', () => {
    const lanes = buildLanes(b, live);
    expect(lanes.map((l) => l.key).sort()).toEqual(
      ['inbox', 'p_ACME-1924', 'p_ACME-1949', 'p_SHOP-033', 'p_agent-hub'].sort(),
    );
    expect(lanes.reduce((n, l) => n + l.issues.length, 0)).toBe(live.length);
    const inbox = lanes.find((l) => l.key === INBOX_LANE)!;
    expect(inbox).toMatchObject({ label: 'Unsorted', color: INBOX_COLOR, waiting: 1 });
    const acme = lanes.find((l) => l.key === 'p_ACME-1949')!;
    expect(acme.label).toBe('ACME-1949 V3 release');
    expect(acme.waiting).toBe(2); // Needs you + CI red
  });

  it('orders lanes by requirement ID, Unsorted last, whatever their state or activity', () => {
    const keys = buildLanes(b, live).map((l) => l.key);
    expect(keys.at(-1)).toBe('inbox');
    const calm = live.filter((i) => i.column !== 'attention' && !i.ci_red);
    expect(
      buildLanes(b, calm)
        .map((l) => l.key)
        .filter((k) => k !== 'inbox'),
    ).toEqual(keys.filter((k) => k !== 'inbox'));
  });

  it('only lanes with cards: a filter that keeps one requirement shows one lane', () => {
    const one = filterIssues(b, b.issues, { ...EMPTY_FILTERS, q: 'SHOP-033' });
    expect(buildLanes(b, one).map((l) => l.key)).toEqual(['p_SHOP-033']);
    expect(buildLanes(b, [])).toEqual([]);
  });

  it('a requirement missing from the board falls into Unsorted', () => {
    const lost = { ...live[0]!, project_id: 'p_gone' };
    expect(buildLanes(b, [lost]).map((l) => l.key)).toEqual([INBOX_LANE]);
  });

  it('folded lanes: stored as a sorted JSON list, bad storage reads as nothing folded', () => {
    expect(parseFolded(null).size).toBe(0);
    expect(parseFolded('not json').size).toBe(0);
    expect(parseFolded('{"a":1}').size).toBe(0);
    expect([...parseFolded('["b",1,"a"]')]).toEqual(['b', 'a']);
    const once = toggleFolded(null, 'p_2');
    expect(once).toBe('["p_2"]');
    const twice = toggleFolded(once, 'inbox');
    expect(twice).toBe('["inbox","p_2"]');
    expect(toggleFolded(twice, 'p_2')).toBe('["inbox"]');
  });
});

describe('lanes per parent task (Jira "Group: Subtask")', () => {
  it('one lane per parent with its sub-tasks (header ID + title, N subtasks), the rest in No subtasks last', () => {
    const all = filterIssues(b, b.issues, { ...EMPTY_FILTERS, archived: true }); // the fixture's sub-tasks are archived
    const lanes = buildParentLanes(b, all);
    const hub = lanes.find((l) => l.key === 'parent:i_hub12')!;
    expect(hub.label).toBe(`HUB-12 ${b.issues.find((i) => i.id === 'i_hub12')!.title}`);
    expect(hub.unit).toBe(' subtasks');
    expect(hub.issues.map((i) => i.id).sort()).toEqual(['i_hub_design', 'i_hub_disc']);
    const last = lanes[lanes.length - 1]!;
    expect(last.key).toBe(NO_PARENT_LANE);
    expect(last.label).toBe('No subtasks');
    // the parent is the lane header, not a card; every other task is in No subtasks
    expect(last.issues.some((i) => i.id === 'i_hub12')).toBe(false);
    expect(last.issues.length + hub.issues.length).toBe(all.length - 1);
  });

  it('no parents in the list: a single No subtasks lane', () => {
    const lanes = buildParentLanes(b, live); // archived sub-tasks are filtered out, so i_hub12 has none in the list
    expect(lanes.map((l) => l.key)).toEqual([NO_PARENT_LANE]);
    expect(lanes[0]!.issues).toHaveLength(live.length);
    expect(lanes[0]!.unit).toBe(' tasks');
  });
});

describe('fixed lane order', () => {
  it('sorts by requirement ID (HUB-R2 before HUB-R10) and ignores activity', async () => {
    const { buildLanes } = await import('./lanes');
    const proj = (id: string, title: string, rid: string) => ({
      id,
      title,
      rid,
      key: '',
      color: '',
      pinned: false,
      archived: false,
    });
    const iss = (id: string, pid: string, last: number, column = 'running') => ({
      id,
      project_id: pid,
      column,
      last_at: last,
      workspaces: [],
    });
    const b = {
      projects: [proj('p1', 'Z', 'HUB-R10'), proj('p2', 'A', 'HUB-R2')],
      issues: [],
    } as never;
    const one = buildLanes(b, [
      iss('i1', 'p1', 100, 'attention'),
      iss('i2', 'p2', 50),
    ] as never).map((l) => l.key);
    const two = buildLanes(b, [iss('i1', 'p1', 50), iss('i2', 'p2', 100, 'done')] as never).map(
      (l) => l.key,
    );
    expect(one).toEqual(['p2', 'p1']);
    expect(two).toEqual(['p2', 'p1']);
  });
});

describe('applyLaneOrder', () => {
  it('puts dragged lanes first in their saved order and keeps the rest in the fixed order', async () => {
    const { applyLaneOrder } = await import('./lanes');
    const ls = ['a', 'b', 'c', 'inbox'].map((key) => ({ key }));
    expect(applyLaneOrder(ls, []).map((l) => l.key)).toEqual(['a', 'b', 'c', 'inbox']);
    expect(applyLaneOrder(ls, ['c', 'a']).map((l) => l.key)).toEqual(['c', 'a', 'b', 'inbox']);
    expect(applyLaneOrder(ls, ['gone', 'b']).map((l) => l.key)).toEqual(['b', 'a', 'c', 'inbox']);
  });
});
