import type { TimelineEvent } from '@shared/types';

import { dayLabel, dayTime, eventLine, foldRepeats, fromBoardEvents, groupByDay, groupByTask, isImportant } from './rows';

const at = (y: number, m: number, d: number, h = 12, min = 0) => new Date(y, m - 1, d, h, min).getTime() / 1000;
const now = at(2026, 12, 20, 15);
const ev = (id: number, kind: string, extra: Partial<TimelineEvent> = {}): TimelineEvent => ({
  id,
  ts: now - id * 60,
  kind,
  issue_id: 'i1',
  text: `${kind} · A`,
  ...extra,
});
const task = { key: '', num: 3, space: 'HUB', seq: 1, title: 'Local agent dashboard' };
const line = (e: TimelineEvent, opts?: { bare?: boolean; dated?: boolean }, count = 1, oldest = e.ts) =>
  eventLine({ e, count, oldest }, task, now, opts);

describe('days', () => {
  it('labels days Today / Yesterday / date, with the year only when it differs', () => {
    expect(dayLabel(at(2026, 12, 20, 1), now)).toBe('Today');
    expect(dayLabel(at(2026, 12, 19, 23), now)).toBe('Yesterday');
    expect(dayLabel(at(2026, 12, 3), now)).toBe('12/3');
    expect(dayLabel(at(2025, 12, 3), now)).toBe('12/3, 2025');
  });

  it('groups newest first, one block per day; by task, the task with the newest event first', () => {
    const evs = [
      ev(1, 'done', { ts: at(2026, 12, 19, 9) }),
      ev(2, 'done', { ts: at(2026, 12, 20, 9), issue_id: 'i2' }),
      ev(3, 'done', { ts: at(2026, 12, 20, 14) }),
      ev(4, 'done', { ts: at(2026, 12, 18) }),
    ];
    const g = groupByDay(evs, now);
    expect(g.map((x) => [x.day, x.items.map((e) => e.id)])).toEqual([
      ['Today', [3, 2]],
      ['Yesterday', [1]],
      ['12/18', [4]],
    ]);
    expect(groupByTask(evs).map((x) => [x.issueId, x.items.map((e) => e.id)])).toEqual([
      ['i1', [3, 1, 4]],
      ['i2', [2]],
    ]);
  });

  it('a row without a day heading names its day', () => {
    expect(dayTime(at(2026, 12, 20, 9, 5), now)).toBe('09:05');
    expect(dayTime(at(2026, 12, 19, 22, 15), now)).toBe('Yesterday 22:15');
    expect(dayTime(at(2026, 12, 3, 8), now)).toBe('12-03 08:00');
  });
});

describe('foldRepeats', () => {
  const folded = (evs: TimelineEvent[]) => foldRepeats(evs).map((r) => [r.e.id, r.count]);

  it("folds a task's finished turns into the newest one, across other tasks' events and changed texts", () => {
    const rows = foldRepeats([
      ev(1, 'turn_done', { text: 'Turn finished · A ($0.52)' }),
      ev(2, 'turn_done', { issue_id: 'i2' }),
      ev(3, 'turn_done'),
      ev(4, 'needs_attention', { issue_id: 'i3' }),
      ev(5, 'turn_done', { text: 'Turn finished · A (old title)' }),
      ev(6, 'turn_done', { issue_id: 'i2' }),
    ]);
    expect(rows.map((r) => [r.e.id, r.count, r.oldest])).toEqual([
      [1, 3, now - 300],
      [2, 2, now - 360],
      [4, 1, now - 240],
    ]);
  });

  it('a state change of the same task ends the run and is never folded away', () => {
    expect(
      folded([
        ev(1, 'turn_done'),
        ev(2, 'turn_done'),
        ev(3, 'needs_attention'),
        ev(4, 'turn_done'),
        ev(5, 'ci_red'),
        ev(6, 'turn_done'),
        ev(7, 'needs_attention'),
      ]),
    ).toEqual([
      [1, 2],
      [3, 1],
      [4, 1],
      [5, 1],
      [6, 1],
      [7, 1],
    ]);
  });

  it('a progress note between two turns does not break the run; two different notes stay two rows', () => {
    expect(
      folded([
        ev(1, 'turn_done'),
        ev(2, 'progress', { progress: '80', detail: 'tests' }),
        ev(3, 'turn_done'),
        ev(4, 'progress', { progress: '60', detail: 'build' }),
        ev(5, 'turn_done'),
      ]),
    ).toEqual([
      [1, 3],
      [2, 1],
      [4, 1],
    ]);
  });

  it('folds the same event said again, but not one that waits for something else', () => {
    const wants = (summary: string) => ({ wants: { kind: 'approval' as const, tool: 'Bash', summary } });
    expect(
      folded([
        ev(1, 'needs_attention', wants('ls')),
        ev(2, 'needs_attention', wants('ls')),
        ev(3, 'needs_attention', wants('rm x')),
        ev(4, 'needs_attention', wants('ls')),
      ]),
    ).toEqual([
      [1, 2],
      [3, 1],
      [4, 1],
    ]);
  });
});

describe('eventLine', () => {
  const pr = { url: 'https://github.com/acme/agent-hub/pull/7', repo: 'acme/agent-hub', number: 7, title: 'Keep the filters' };

  it('says every kind as the design writes it, the task ID first', () => {
    const say = (e: TimelineEvent) => {
      const l = line(e);
      return [l.word, l.text, l.detail, l.tone, l.big];
    };
    expect(say(ev(1, 'merged', { pr }))).toEqual(['Merged', 'HUB-1 · agent-hub #7 Keep the filters', '', 'ok', true]);
    expect(say(ev(1, 'ci_red', { pr, ci: { fail: 1, pass: 8, failed: ['lint'] } }))).toEqual([
      'CI failed',
      'HUB-1 · agent-hub #7',
      'lint 1 failed · 8 passed',
      'bad',
      true,
    ]);
    expect(say(ev(1, 'needs_attention', { wants: { kind: 'approval', tool: 'Bash', summary: 'pnpm test' } }))).toEqual([
      'Needs you',
      'HUB-1 wants to run pnpm test',
      '',
      'warn',
      true,
    ]);
    expect(say(ev(1, 'needs_attention', { wants: { kind: 'approval', tool: 'Write', summary: 'a.md' } }))[1]).toBe(
      'HUB-1 wants to use Write a.md',
    );
    expect(say(ev(1, 'needs_attention', { wants: { kind: 'dispatch', tool: '', summary: 'Opus' } }))[1]).toBe(
      'HUB-1 wants to start Opus',
    );
    expect(say(ev(1, 'needs_attention', { detail: 'Which colour?' }))).toEqual([
      'Needs you',
      'HUB-1 Local agent dashboard',
      'Which colour?',
      'warn',
      true,
    ]);
    expect(say(ev(1, 'review', { pr }))).toEqual([
      'Moved to In review',
      'HUB-1 · agent-hub #7 Keep the filters',
      '',
      'blue',
      true,
    ]);
    expect(say(ev(1, 'done'))).toEqual(['Done', 'HUB-1 Local agent dashboard', '', 'ok', true]);
    expect(say(ev(1, 'turn_done'))).toEqual(['Turn finished', 'HUB-1 Local agent dashboard', '', '', false]);
    expect(say(ev(1, 'progress', { progress: '72', detail: 'running tests' }))).toEqual([
      'Progress',
      'HUB-1 72% · running tests',
      '',
      'blue',
      false,
    ]);
    expect(say(ev(1, 'progress', { progress: '3/5' }))[1]).toBe('HUB-1 3/5');
    expect(say(ev(1, 'start', { by: 'codex', claimed: true }))[1]).toBe('HUB-1 Local agent dashboard · Codex claimed it');
    expect(say(ev(1, 'start', { by: 'Opus' }))[1]).toBe('HUB-1 Local agent dashboard · Opus');
  });

  it('a fold says its latest and earliest time; one minute of repeats does not', () => {
    const e = ev(0, 'turn_done', { ts: at(2026, 12, 20, 14, 20) });
    expect(line(e, {}, 7, at(2026, 12, 20, 11, 5)).detail).toBe('latest 14:20, earliest 11:05');
    expect(line(e, {}, 2, e.ts).detail).toBe('');
  });

  it('under a task heading the row does not repeat the ID and the title', () => {
    expect(line(ev(1, 'turn_done'), { bare: true }).text).toBe('');
    expect(line(ev(1, 'merged', { pr }), { bare: true }).text).toBe('agent-hub #7 Keep the filters');
    expect(line(ev(1, 'start', { by: 'codex', claimed: true }), { bare: true }).text).toBe('Codex claimed it');
  });

  it('a title that already starts with the ID is not given it twice', () => {
    const l = eventLine({ e: ev(1, 'done'), count: 1, oldest: 0 }, { ...task, title: 'HUB-1: fix it' }, now);
    expect(l.text).toBe('HUB-1: fix it');
  });

  it('an unknown kind and a task without an ID still read', () => {
    const l = eventLine({ e: ev(1, 'new_kind'), count: 1, oldest: 0 }, undefined, now);
    expect([l.word, l.text]).toEqual(['new_kind', 'Untitled']);
  });
});

it('five kinds are important', () => {
  expect(
    ['merged', 'ci_red', 'needs_attention', 'review', 'done', 'turn_done', 'progress', 'start', 'pr_ready'].map(isImportant),
  ).toEqual([true, true, true, true, true, false, false, false, false]);
});

it('fromBoardEvents reads the PR out of the text and leaves events of no task out', () => {
  const b = (id: number, kind: string, ref: string, text: string) => ({ id, ts: 1, kind, ref, text, major: false, seen: false });
  const got = fromBoardEvents([
    b(1, 'ci_red', 'issue:i1', 'CI failed · agent-hub#14'),
    b(2, 'major', 'issue:i1', 'Breakthrough · all pass'),
    b(3, 'needs_attention', 'run:r1', 'x'),
  ]);
  expect(got.map((e) => [e.id, e.pr?.repo, e.pr?.number, e.detail])).toEqual([
    [1, 'agent-hub', 14, undefined],
    [2, undefined, undefined, 'all pass'],
  ]);
});
