import { SkinProvider } from '@agent-hub/ui';
import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { fixtureBoard } from '@/lib/api';

import { BoardTimeline, dayLabel, eventTone, foldChurn, foldRepeats, groupByDay } from './Timeline';

vi.mock('@agent-hub/ui/lib/material', () => ({ useMaterial: (on: boolean) => on }));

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
      a(1, 'run_done', 'Turn finished · A'),
      a(2, 'run_done', 'Turn finished · A'),
      a(3, 'needs_attention', 'Needs you · A'),
      a(4, 'run_done', 'Turn finished · A'),
    ]);
    expect(rows.map((r) => [r.e.id, r.folded.map((x) => x.id)])).toEqual([[1, [2, 3, 4]]]);
  });

  it('maps kinds to the dot colours; a finished turn is the quiet one', () => {
    expect(eventTone('needs_attention')).toBe('warn');
    expect(eventTone('run_failed')).toBe('warn');
    expect(eventTone('ci_red')).toBe('warn');
    expect(eventTone('major')).toBe('ok');
    expect(eventTone('pr_ready')).toBe('');
    expect(eventTone('turn_done')).toBe('turn');
    expect(eventTone('run_done')).toBe('ok'); // a hub run that finished is a change of state
  });
});

describe('foldRepeats', () => {
  const t0 = at(2026, 12, 20, 9);
  const a = (id: number, kind: string, text: string, ref = 'issue:i1') => ({
    ...ev(id, t0 - id * 60, kind),
    text,
    ref,
  });

  it("folds a task's finished turns into the newest one, across other tasks' events and changed texts", () => {
    const rows = foldRepeats([
      a(1, 'turn_done', 'Turn finished · A ($0.52)'),
      a(2, 'turn_done', 'Turn finished · B', 'issue:i2'),
      a(3, 'turn_done', 'Turn finished · A'),
      a(4, 'needs_attention', 'Needs you · C', 'issue:i3'),
      a(5, 'turn_done', 'Turn finished · A (old title)'),
      a(6, 'turn_done', 'Turn finished · B', 'issue:i2'),
    ]);
    expect(rows.map((r) => [r.e.id, r.count])).toEqual([
      [1, 3],
      [2, 2],
      [4, 1],
    ]);
    expect(rows[0]?.e.ts).toBe(t0 - 60); // the latest time
  });

  it('another event of the same task ends the run: state changes are never folded away', () => {
    const rows = foldRepeats([
      a(1, 'turn_done', 'Turn finished · A'),
      a(2, 'turn_done', 'Turn finished · A'),
      a(3, 'needs_attention', 'Needs you · A'),
      a(4, 'turn_done', 'Turn finished · A'),
      a(5, 'ci_red', 'CI failed · shop#12'),
      a(6, 'turn_done', 'Turn finished · A'),
    ]);
    expect(rows.map((r) => [r.e.kind, r.count])).toEqual([
      ['turn_done', 2],
      ['needs_attention', 1],
      ['turn_done', 1],
      ['ci_red', 1],
      ['turn_done', 1],
    ]);
  });

  it('folds the same event said again, but not a different one of the same kind', () => {
    const rows = foldRepeats([
      a(1, 'needs_attention', 'Needs you · A'),
      a(2, 'needs_attention', 'Needs you · A'),
      a(3, 'needs_attention', 'Needs you · A: pick a colour'),
      a(4, 'needs_attention', 'Needs you · A'),
    ]);
    expect(rows.map((r) => [r.e.id, r.count])).toEqual([
      [1, 2],
      [3, 1],
      [4, 1],
    ]);
  });
});

describe('BoardTimeline', () => {
  for (const skin of ['material3', 'board-v2'] as const) {
    it(`one row per run of turns with × N; state changes keep their own rows · ${skin}`, () => {
      const board = fixtureBoard();
      const one = board.issues[0]!;
      const two = board.issues[1]!;
      const e = (id: number, kind: string, text: string, iid = one.id) => ({
        id,
        ts: board.now - id * 120,
        kind,
        ref: `issue:${iid}`,
        text,
        major: false,
        seen: false,
      });
      board.events = [
        e(1, 'turn_done', 'Turn finished · A'),
        e(2, 'turn_done', 'Turn finished · B', two.id),
        e(3, 'turn_done', 'Turn finished · A'),
        e(4, 'turn_done', 'Turn finished · A'),
        e(5, 'needs_attention', 'Needs you · A'),
        e(6, 'ci_red', 'CI failed · shop#12'),
      ];
      const { container } = render(
        <SkinProvider serverSkin={skin}>
          <BoardTimeline board={board} list={board.issues} />
        </SkinProvider>,
      );
      const rows = [...container.querySelectorAll('.tl > div')];
      expect(rows.map((r) => [r.getAttribute('data-kind'), r.className])).toEqual([
        ['turn_done', 'turn'],
        ['turn_done', 'turn'],
        ['needs_attention', 'warn'],
        ['ci_red', 'warn'],
      ]);
      expect(rows[0]).toHaveTextContent('Turn finished · A× 3');
      expect(rows[0]?.querySelector('.tl-n')).toHaveAttribute('title', '3 times in a row');
      expect(rows[1]?.querySelector('.tl-n')).toBeNull();
      // the folded row carries the latest turn's time (2 minutes ago), not the first one's
      expect(rows[0]).toHaveTextContent('2 min ago');
      expect(container.querySelector('button')).toBeNull(); // no "more from this task" expander any more
    });
  }
});
