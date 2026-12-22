import type { Board, Issue, Pr, Project } from '@shared/types';

import { ZH_CATEGORY_PREFIX, ZH_THEME_NAMES } from '@/i18n/zh-data';

import { fixtureBoard } from './api';
import {
  activityOf,
  CATEGORIES,
  categoryOf,
  estimateSum,
  isOverdue,
  linkedOutside,
  planDay,
  plannedFinish,
  progressOf,
  reqDescription,
  reqId,
  requirementPrs,
  themeColor,
  today,
} from './hierarchy';

/** The Chinese title-prefix word for a category, and the Chinese name of a theme (agents write both in data). */
const zhWord = (cat: string) => Object.keys(ZH_CATEGORY_PREFIX).find((w) => ZH_CATEGORY_PREFIX[w] === cat)!;
const zhTheme = (name: string) => Object.keys(ZH_THEME_NAMES).find((w) => ZH_THEME_NAMES[w] === name)!;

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

  it("category: the server's wins, else title prefix, then repo side, then misc", () => {
    expect(
      categoryOf(
        iss({ title: '[FE] x', repo: 'backend', category: 'qa', category_source: 'agent' }),
      ),
    ).toEqual({ cat: 'qa', src: 'agent' });
    expect(categoryOf(iss({ title: `\u3010${zhWord('backend')}\u3011x`, repo: 'h5' }))).toEqual({
      cat: 'backend',
      src: 'title',
    });
    expect(categoryOf(iss({ title: `[${zhWord('qa')}] x` })).cat).toBe('qa');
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

  it('progress counts attention / review as In progress, ignores archived, and sums estimates', () => {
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

  it('theme colours: known names (in both languages), a stable pick for the rest', () => {
    expect(themeColor('Frontend')).toBe('#85b8ff');
    expect(themeColor(zhTheme('Frontend'))).toBe('#85b8ff'); // the Chinese name shares the colour
    expect(themeColor('Some theme')).toBe(themeColor('Some theme'));
  });

  it("a requirement's PRs: from its conversations and the board's lists, each once, merged wins", () => {
    const pr = (n: number, state: string) => ({ url: `https://x/pull/${n}`, number: n, state }) as unknown as Pr;
    const a = iss({ id: 'a', workspaces: [{ prs: [pr(1, 'OPEN'), pr(2, 'MERGED')] }] as never });
    const z = iss({ id: 'z', workspaces: [{ prs: [pr(1, 'MERGED'), pr(3, 'CLOSED')] }] as never });
    const b = {
      prs: [{ ...pr(2, 'OPEN'), issue_id: 'a' }, { ...pr(4, 'OPEN'), issue_id: 'z' }],
      merged_prs: [{ ...pr(5, 'MERGED'), issue_id: 'a' }, { ...pr(6, 'MERGED'), issue_id: 'other' }],
    } as unknown as Board;
    const got = requirementPrs(b, [a, z]).map((x) => [x.pr.number, x.pr.state, x.issue.id]);
    expect(got).toEqual([
      [1, 'MERGED', 'a'],
      [2, 'MERGED', 'a'],
      [3, 'CLOSED', 'z'],
      [4, 'OPEN', 'z'],
      [5, 'MERGED', 'a'],
    ]);
    expect(requirementPrs(undefined, [])).toEqual([]);
  });

  it('planned finish: the latest type, short this year', () => {
    expect(plannedFinish({ qa: '2026-12-15', frontend: '2026-12-24' })).toBe('2026-12-24');
    expect(plannedFinish({})).toBe('');
    expect(plannedFinish(undefined)).toBe('');
    const now = new Date(2026, 11, 20).getTime();
    expect(planDay('2026-12-24', now)).toBe('12-24');
    expect(planDay('2027-01-08', now)).toBe('2027-01-08');
  });

  it('requirement ID, description fallback, overdue dates', () => {
    expect(reqId({ rid: 'HUB-R3', key: 'X' } as Project)).toBe('HUB-R3');
    expect(reqId({ rid: undefined, key: 'ACME-1' } as unknown as Project)).toBe('ACME-1');
    const p = { body: '' } as Project;
    expect(
      reqDescription(p, [
        iss({ num: 2, body: 'later' }),
        iss({ num: 1, claims: [{ text: 'Notes from the first agent' } as never] }),
      ]),
    ).toBe('Notes from the first agent');
    expect(reqDescription({ body: 'own' } as Project, [])).toBe('own');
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
  const issue = (id: string) =>
    ({
      id,
      key: `HUB-${id.slice(1)}`,
      space: 'HUB',
      seq: 1,
      title: 't',
      column: 'running',
      last_at: 0,
      workspaces: [],
      claims: [],
    }) as never;

  it('turns the same line × 3 into one row with a count and keeps other rows apart', async () => {
    const { activityOf } = await import('./hierarchy');
    const ev = (ts: number, text: string) => ({ ts, text, kind: 'needs_attention', ref: 'issue:i1' });
    const b = {
      events: [
        ev(100, 'Needs you · A'),
        ev(90, 'Needs you · A'),
        ev(80, 'Needs you · A'),
        ev(70, 'Needs you · A: pick a colour'),
        ev(60, 'Needs you · A'),
      ],
    } as never;
    const out = activityOf(b, [issue('i1')]);
    expect(out.map((a) => [a.text, a.count ?? 1])).toEqual([
      ['Needs you · A', 3],
      ['Needs you · A: pick a colour', 1],
      ['Needs you · A', 1],
    ]);
    expect(out[0]?.ts).toBe(100);
  });

  it("folds a task's finished turns whatever their text, per task, and stops at any other row of that task", async () => {
    const { activityOf } = await import('./hierarchy');
    const ev = (ts: number, kind: string, text: string, iid = 'i1') => ({ ts, kind, text, ref: `issue:${iid}` });
    const b = {
      events: [
        ev(100, 'turn_done', 'Turn finished · A ($0.52)'),
        ev(95, 'turn_done', 'Turn finished · B', 'i2'),
        ev(90, 'turn_done', 'Turn finished · A'),
        ev(85, 'turn_done', 'Turn finished · B', 'i2'),
        ev(80, 'turn_done', 'Turn finished · A'),
        ev(70, 'needs_attention', 'Needs you · A'),
        ev(60, 'turn_done', 'Turn finished · A'),
      ],
    } as never;
    const out = activityOf(b, [issue('i1'), issue('i2')]);
    expect(out.map((a) => [a.issueId, a.event, a.count ?? 1, a.ts])).toEqual([
      ['i1', 'turn_done', 3, 100],
      ['i2', 'turn_done', 2, 95],
      ['i1', 'needs_attention', 1, 70],
      ['i1', 'turn_done', 1, 60],
    ]);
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

  it('100% while the task is still In progress is "wrapping up", in no other column and at no other value', async () => {
    const { agentProgress } = await import('./board');
    const at = (progress: string, column?: string) =>
      agentProgress({ claims: [{ progress, updated_at: 1 }], column } as never);
    expect(at('100', 'running')).toMatchObject({
      pct: 100,
      label: '100%',
      wrapping: true,
      title: 'Progress 100% · Wrapping up',
    });
    expect(at('5/5', 'running')).toMatchObject({
      label: '5/5',
      wrapping: true,
      title: 'Step 5 of 5 (100%) · Wrapping up',
    });
    expect(at('99', 'running')).toMatchObject({ wrapping: false, title: 'Progress 99%' });
    expect(at('4/5', 'running')).toMatchObject({ wrapping: false });
    for (const column of ['todo', 'attention', 'review', 'done', undefined])
      expect(at('100', column)).toMatchObject({ pct: 100, wrapping: false, title: 'Progress 100%' });
  });
});
