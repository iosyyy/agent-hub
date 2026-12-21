import type { Board, Issue, Project } from '@shared/types';

import { fixtureBoard } from './api';
import {
  activityOf,
  CATEGORIES,
  categoryOf,
  estimateSum,
  isOverdue,
  linkedOutside,
  progressOf,
  reqDescription,
  reqId,
  themeColor,
  themeTree,
  today,
} from './hierarchy';

const iss = (x: Partial<Issue>) =>
  ({
    id: 'i',
    title: '',
    repo: '',
    column: 'todo',
    archived: false,
    workspaces: [],
    ...x,
  }) as Issue;

describe('design H1 helpers', () => {
  it('thirteen categories, each with a chip label and a long label', () => {
    expect(CATEGORIES.map((c) => c[0])).toEqual([
      'pm',
      'design',
      'data',
      'backend',
      'frontend',
      'qa',
      'ops',
      'docs',
      'research',
      'bug',
      'refactor',
      'security',
      'misc',
    ]);
    expect(CATEGORIES.find((c) => c[0] === 'pm')![1]).toBe('PM');
  });

  it("category: the server's wins, else title prefix, then repo side, then 杂项", () => {
    expect(
      categoryOf(
        iss({ title: '[FE] x', repo: 'backend', category: 'qa', category_source: 'agent' }),
      ),
    ).toEqual({ cat: 'qa', src: 'agent' });
    expect(categoryOf(iss({ title: '【后端】x', repo: 'h5' }))).toEqual({
      cat: 'backend',
      src: 'title',
    });
    expect(categoryOf(iss({ title: '[测试] x' })).cat).toBe('qa');
    expect(categoryOf(iss({ title: 'x', repo: 'acme-h5' }))).toEqual({
      cat: 'frontend',
      src: 'repo',
    });
    expect(categoryOf(iss({ title: 'x', repo: 'acme-backend' }))).toEqual({
      cat: 'backend',
      src: 'repo',
    });
    expect(categoryOf(iss({ title: 'x', repo: 'agent-hub' }))).toEqual({
      cat: 'misc',
      src: 'default',
    });
  });

  it('progress counts attention / review as 进行中, ignores archived, and sums estimates', () => {
    const l = [
      iss({ column: 'done' }),
      iss({ column: 'done' }),
      iss({ column: 'done' }),
      iss({ column: 'review', estimate: 2 }),
      iss({ column: 'todo', estimate: 0.5 }),
      iss({ column: 'todo', archived: true }),
    ];
    expect(progressOf(l)).toEqual({ done: 3, doing: 1, todo: 1, pct: 60 });
    expect(progressOf([])).toEqual({ done: 0, doing: 0, todo: 0, pct: 0 });
    expect(estimateSum(l)).toBe(2.5);
    expect(estimateSum([iss({})])).toBeNull();
  });

  it('theme tree: one space, themes in the board order, 未分主题 last, archived left out', () => {
    const p = (id: string, theme: string | null, space = 'HUB', archived = false) =>
      ({ id, title: id, theme, space, archived }) as unknown as Project;
    const b = {
      projects: [
        p('a', '协作'),
        p('b', null),
        p('c', '前端'),
        p('d', '协作'),
        p('e', '前端', 'SHOP'),
        p('f', '数据', 'HUB', true),
      ],
    } as unknown as Board;
    const t = themeTree(b, 'HUB');
    expect(t.map((g) => [g.theme, g.items.map((x) => x.id)])).toEqual([
      ['协作', ['a', 'd']],
      ['前端', ['c']],
      ['', ['b']],
    ]);
    expect(themeColor('前端')).toBe('#85b8ff');
    expect(themeColor('某主题')).toBe(themeColor('某主题'));
  });

  it('requirement ID, description fallback, overdue dates', () => {
    expect(reqId({ rid: 'HUB-R3', key: 'X' } as Project)).toBe('HUB-R3');
    expect(reqId({ rid: undefined, key: 'ACME-1' } as unknown as Project)).toBe('ACME-1');
    const p = { body: '' } as Project;
    expect(
      reqDescription(p, [
        iss({ num: 2, body: 'later' }),
        iss({ num: 1, claims: [{ text: '第一个 agent 的说明' } as never] }),
      ]),
    ).toBe('第一个 agent 的说明');
    expect(reqDescription({ body: '自己的' } as Project, [])).toBe('自己的');
    const now = new Date(2026, 11, 20, 12).getTime();
    expect(today(now)).toBe('2026-12-20');
    expect(isOverdue('2026-12-19', now)).toBe(true);
    expect(isOverdue('2026-12-20', now)).toBe(false);
    expect(isOverdue('', now)).toBe(false);
  });

  it('activity (newest first) and linked tasks from the board', () => {
    const b = fixtureBoard();
    const list = b.issues.filter((i) => i.project_id === 'p_ACME-1949');
    const a = activityOf(b, list, 50);
    expect(a.length).toBeGreaterThan(0);
    expect(a.map((x) => x.ts)).toEqual([...a.map((x) => x.ts)].sort((x, y) => y - x));
    expect(a.every((x) => list.some((i) => i.id === x.issueId))).toBe(true);
    const withRel = b.issues.find((i) => (i.relations ?? []).length);
    if (withRel) expect(linkedOutside(b, [withRel]).length).toBeGreaterThan(0);
  });
});

describe('activityOf folds back-to-back repeats', () => {
  it('turns 跑完了 × 3 into one row with a count and keeps other rows apart', async () => {
    const { activityOf } = await import('./hierarchy');
    const i = {
      id: 'i1',
      key: 'HUB-1',
      space: 'HUB',
      seq: 1,
      title: 't',
      column: 'running',
      last_at: 0,
      workspaces: [],
      claims: [],
    } as never;
    const ev = (ts: number, text: string) => ({ ts, text, ref: 'issue:i1' });
    const b = {
      events: [
        ev(100, '跑完了'),
        ev(90, '跑完了'),
        ev(80, '跑完了'),
        ev(70, '等你处理'),
        ev(60, '跑完了'),
      ],
    } as never;
    const out = activityOf(b, [i]);
    expect(out.map((a) => [a.text, a.count ?? 1])).toEqual([
      ['跑完了', 3],
      ['等你处理', 1],
      ['跑完了', 1],
    ]);
    expect(out[0]?.ts).toBe(100);
  });
});

describe('agentProgress', () => {
  it('reads the newest claim with progress: percent or steps', async () => {
    const { agentProgress } = await import('./board');
    expect(agentProgress({ claims: [] } as never)).toBeNull();
    expect(agentProgress({ claims: [{ progress: '60', updated_at: 1 }] } as never)).toMatchObject({
      pct: 60,
      label: '60%',
    });
    expect(
      agentProgress({
        claims: [
          { progress: '1/4', updated_at: 1 },
          { progress: '3/5', updated_at: 2 },
        ],
      } as never),
    ).toMatchObject({ pct: 60, label: '3/5' });
  });
});
