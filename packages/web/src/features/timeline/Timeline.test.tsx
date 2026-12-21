import { describe, expect, it } from 'vitest';

import { dayLabel, eventTone, foldChurn, groupByDay } from './Timeline';

const at = (y: number, m: number, d: number, h = 12) => new Date(y, m - 1, d, h).getTime() / 1000;
const ev = (id: number, ts: number, kind = 'run_done') => ({
  id,
  ts,
  kind,
  ref: 'issue:i1',
  text: `e${id}`,
  major: false,
  seen: false,
});

describe('timeline', () => {
  const now = at(2026, 12, 20, 15);

  it('labels days Today / Yesterday / date, with the year only when it differs', () => {
    expect(dayLabel(at(2026, 12, 20, 1), now)).toBe('Today');
    expect(dayLabel(at(2026, 12, 19, 23), now)).toBe('Yesterday');
    expect(dayLabel(at(2026, 12, 3), now)).toBe('12/3');
    expect(dayLabel(at(2025, 12, 3), now)).toBe('12/3, 2025');
  });

  it('groups newest first, one block per day', () => {
    const g = groupByDay(
      [
        ev(1, at(2026, 12, 19, 9)),
        ev(2, at(2026, 12, 20, 9)),
        ev(3, at(2026, 12, 20, 14)),
        ev(4, at(2026, 12, 18)),
      ],
      now,
    );
    expect(g.map((x) => x.day)).toEqual(['Today', 'Yesterday', '12/18']);
    expect(g[0]?.items.map((e) => e.id)).toEqual([3, 2]);
  });

  it('folds three or more back-to-back turns of one task, keeps the rest', () => {
    const t = at(2026, 12, 20, 9);
    const a = (id: number, kind: string, ref = 'issue:i1') => ({ ...ev(id, t - id, kind), ref });
    const rows = foldChurn([
      a(1, 'needs_attention'),
      a(2, 'run_done'),
      a(3, 'needs_attention'),
      a(4, 'major'),
      a(5, 'run_done', 'issue:i2'),
      a(6, 'run_done'),
    ]);
    expect(rows.map((r) => [r.e.id, r.folded.map((x) => x.id)])).toEqual([
      [1, [2, 3]],
      [4, []],
      [5, []],
      [6, []],
    ]);
  });

  it('folds two or more identical events of one task, whatever the kind', () => {
    const t = at(2026, 12, 20, 9);
    const a = (id: number, text: string, kind = 'attention') => ({ ...ev(id, t - id, kind), text });
    const rows = foldChurn([
      a(1, 'Waiting for your approval · Bash ls'),
      a(2, 'Waiting for your approval · Bash ls'),
      a(3, 'Waiting for your approval · Bash ls'),
      a(4, 'Waiting for your approval · Bash rm'),
      a(5, 'Breakthrough', 'major'),
    ]);
    expect(rows.map((r) => [r.e.id, r.folded.map((x) => x.id)])).toEqual([
      [1, [2, 3]],
      [4, []],
      [5, []],
    ]);
  });

  it('a turn run of one task folds whole even where two events read the same', () => {
    const t = at(2026, 12, 20, 9);
    const a = (id: number, kind: string, text: string) => ({ ...ev(id, t - id, kind), text });
    const rows = foldChurn([
      a(1, 'run_done', 'Finished · A'),
      a(2, 'run_done', 'Finished · A'),
      a(3, 'needs_attention', 'Needs you · A'),
      a(4, 'run_done', 'Finished · A'),
    ]);
    expect(rows.map((r) => [r.e.id, r.folded.map((x) => x.id)])).toEqual([[1, [2, 3, 4]]]);
  });

  it('maps kinds to the two dot colours', () => {
    expect(eventTone('needs_attention')).toBe('warn');
    expect(eventTone('run_failed')).toBe('warn');
    expect(eventTone('major')).toBe('ok');
    expect(eventTone('pr_ready')).toBe('');
  });
});
