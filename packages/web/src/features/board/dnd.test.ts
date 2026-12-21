import { DRAG_IDLE, DRAG_THRESHOLD, dragReducer, dropTarget, type Hit, pointerDrag } from './dnd';

const issues = [
  { id: 'a', column: 'todo' as const },
  { id: 'b', column: 'review' as const },
];

describe('drag and drop reducer', () => {
  it('tracks the card in the air and the column under it', () => {
    let s = dragReducer(DRAG_IDLE, { type: 'start', id: 'a', from: 'todo' });
    expect(s).toEqual({ id: 'a', from: 'todo', over: null, lane: null, overLane: null });
    s = dragReducer(s, { type: 'over', col: 'review' });
    expect(s.over).toBe('review');
    expect(dragReducer(s, { type: 'over', col: 'review' })).toBe(s); // same column: no new state
    expect(dragReducer(s, { type: 'leave', col: 'running' })).toBe(s); // leaving another column changes nothing
    expect(dragReducer(s, { type: 'leave', col: 'review' }).over).toBeNull();
    expect(dragReducer(s, { type: 'end' })).toEqual(DRAG_IDLE);
  });

  it('ignores hover when nothing is dragged', () => {
    expect(dragReducer(DRAG_IDLE, { type: 'over', col: 'done' })).toBe(DRAG_IDLE);
  });

  it('a drop moves to another column; same column or unknown card = nothing', () => {
    const s = dragReducer(DRAG_IDLE, { type: 'start', id: 'a', from: 'todo' });
    expect(dropTarget(s, 'review', issues)).toBe('review');
    expect(dropTarget(s, 'todo', issues)).toBeNull();
    expect(dropTarget({ ...s, id: 'zz' }, 'done', issues)).toBeNull();
    expect(dropTarget(DRAG_IDLE, 'done', issues)).toBeNull();
  });

  it('with lanes, a card only drops into the columns of its own lane', () => {
    const s = dragReducer(DRAG_IDLE, { type: 'start', id: 'a', from: 'todo', lane: 'p_1' });
    expect(dragReducer(s, { type: 'over', col: 'review', lane: 'p_2' })).toBe(s); // another lane is not a target
    const over = dragReducer(s, { type: 'over', col: 'review', lane: 'p_1' });
    expect(over).toMatchObject({ over: 'review', overLane: 'p_1' });
    expect(dragReducer(over, { type: 'leave', col: 'review', lane: 'p_2' })).toBe(over);
    expect(dragReducer(over, { type: 'leave', col: 'review', lane: 'p_1' }).over).toBeNull();
    expect(dropTarget(s, 'review', issues, 'p_1')).toBe('review');
    expect(dropTarget(s, 'review', issues, 'p_2')).toBeNull();
    expect(dropTarget(s, 'review', issues)).toBeNull(); // picked up in a lane, dropped on a lane-less column
  });
});

describe('pointer drag session', () => {
  // cells laid out 100 px wide from x = 0: todo, attention, running, review, done; lane by row (y < 100 = p_1, else p_2)
  const cols = ['todo', 'attention', 'running', 'review', 'done'] as const;
  const hitAt = (x: number, y: number): Hit =>
    x < 0 || x >= 500 ? null : { col: cols[Math.floor(x / 100)]!, lane: y < 100 ? 'p_1' : 'p_2' };
  const setup = (lane: string | null = 'p_1') => {
    const log: string[] = [];
    const ends: Hit[] = [];
    const d = pointerDrag(
      { x: 50, y: 50, lane },
      {
        hitAt:
          lane === null
            ? (x, y) => {
                const h = hitAt(x, y);
                return h && { ...h, lane: null };
              }
            : hitAt,
        onLift: () => log.push('lift'),
        onMove: (dx, dy) => log.push(`move ${dx},${dy}`),
        onHover: (h) => log.push(`hover ${h ? h.col : '-'}`),
        onEnd: (h) => ends.push(h),
      },
    );
    return { d, log, ends };
  };

  it('stays a click below the 4 px threshold: no lift, the release lets the click through', () => {
    const { d, log, ends } = setup();
    d.move(52, 52); // 2.8 px
    expect(DRAG_THRESHOLD).toBe(4);
    expect(d.phase).toBe('pressed');
    expect(log).toEqual([]);
    expect(d.up()).toBe(false); // the card's click opens it
    expect(ends).toEqual([]);
  });

  it('lifts at 4 px, follows every move, drops on the cell under the pointer, swallows the click', () => {
    const { d, log, ends } = setup();
    d.move(54, 50);
    expect(d.phase).toBe('lifted');
    d.move(160, 60);
    d.move(361, 70);
    expect(log).toEqual([
      'lift',
      'move 4,0',
      'hover todo',
      'move 110,10',
      'hover attention',
      'move 311,20',
      'hover review',
    ]);
    expect(d.up()).toBe(true);
    expect(ends).toEqual([{ col: 'review', lane: 'p_1' }]);
  });

  it('keeps the lane rule: a cell of another lane is no target, a drop there does nothing', () => {
    const { d, log, ends } = setup();
    d.move(250, 50);
    d.move(250, 150); // same column, lane p_2
    expect(d.hit).toBeNull();
    expect(log.filter((x) => x.startsWith('hover'))).toEqual(['hover running', 'hover -']);
    d.up();
    expect(ends).toEqual([null]);
  });

  it('without lanes every cell is a target', () => {
    const { d, ends } = setup(null);
    d.move(450, 300);
    d.up();
    expect(ends).toEqual([{ col: 'done', lane: null }]);
  });

  it('Escape (abort) puts the card back: no drop, later moves ignored, the release opens nothing', () => {
    const { d, log, ends } = setup();
    d.move(250, 50);
    d.abort();
    expect(ends).toEqual([null]);
    expect(d.phase).toBe('aborted');
    d.move(400, 50);
    expect(log.at(-1)).toBe('hover running');
    expect(d.up()).toBe(true);
    expect(ends).toEqual([null]);
  });

  it('abort before the lift changes nothing (the press is still a click)', () => {
    const { d, ends } = setup();
    d.abort();
    expect(d.phase).toBe('pressed');
    expect(d.up()).toBe(false);
    expect(ends).toEqual([]);
  });

  it('refresh re-hit-tests after the board scrolled under a still pointer', () => {
    let shift = 0;
    const ends: Hit[] = [];
    const d = pointerDrag(
      { x: 50, y: 50, lane: null },
      {
        hitAt: (x) => ({ col: cols[Math.floor((x + shift) / 100)]!, lane: null }),
        onLift: () => {},
        onMove: () => {},
        onHover: () => {},
        onEnd: (h) => ends.push(h),
      },
    );
    d.move(150, 50);
    expect(d.hit?.col).toBe('attention');
    shift = 200;
    d.refresh();
    expect(d.hit?.col).toBe('review');
  });
});
