import { describe, expect, it } from 'vitest';

import { isUserMove, layoutKey, markUserMove, planFlip, type Rect } from './flip';

const r = (x: number, y: number): Rect => ({ x, y, w: 260, h: 80 });

describe('card move animation', () => {
  it('animates moves, new cards and removed cards that nobody dragged', () => {
    const prev = new Map([
      ['a', r(0, 0)],
      ['b', r(0, 90)],
      ['gone', r(0, 180)],
    ]);
    const next = new Map([
      ['a', r(280, 0)], // a refresh moved it one column right
      ['b', r(0, 90)], // stayed
      ['new', r(0, 0)],
    ]);
    expect(planFlip(prev, next, () => false)).toEqual({
      moves: [{ id: 'a', dx: -280, dy: 0 }],
      enters: ['new'],
      leaves: ['gone'],
    });
  });

  it('does not animate a card the user moved (the drop, the optimistic move and the refresh after it)', () => {
    const prev = new Map([['mine', r(0, 0)]]);
    const next = new Map([['mine', r(560, 40)]]);
    markUserMove('mine', 1000);
    expect(isUserMove('mine', 2000)).toBe(true);
    expect(planFlip(prev, next, (id) => isUserMove(id, 2000)).moves).toEqual([]);
    // later, a move made elsewhere animates again
    expect(isUserMove('mine', 1000 + 7000)).toBe(false);
    expect(planFlip(prev, next, (id) => isUserMove(id, 9000)).moves).toEqual([{ id: 'mine', dx: -560, dy: -40 }]);
  });

  it('animates nothing on the first layout and ignores sub-pixel jitter', () => {
    expect(planFlip(null, new Map([['a', r(0, 0)]]))).toEqual({ moves: [], enters: [], leaves: [] });
    expect(planFlip(new Map([['a', r(0, 0)]]), new Map([['a', r(0.5, 0.5)]]), () => false).moves).toEqual([]);
  });

  it('keys the layout on column, lane and archive state', () => {
    const a = { id: 'a', column: 'running', project_id: 'p1' };
    expect(layoutKey([a], 'project')).not.toBe(layoutKey([{ ...a, column: 'done' }], 'project'));
    expect(layoutKey([a], 'project')).not.toBe(layoutKey([{ ...a, project_id: 'p2' }], 'project'));
    expect(layoutKey([a], '')).toBe(layoutKey([{ ...a, project_id: 'p2' }], ''));
  });
});
