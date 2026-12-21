import { cellOf, edgeScroller, edgeSpeed } from './useBoardDnd';

describe('board pointer drag: DOM helpers', () => {
  it('hit test: a lane cell or a column with data-col, its lane; column heads are not targets', () => {
    document.body.innerHTML = `
      <div class="lheads"><div class="lh" data-col="todo"><span id="h">To do</span></div></div>
      <section class="lane" data-lane="p_1"><div class="lrow"><div class="cell" data-col="review"><div class="card"><span id="c">x</span></div></div></div></section>
      <section class="col" data-col="done"><div class="cards"><span id="d">y</span></div></section>`;
    expect(cellOf(document.getElementById('c'))).toEqual({ col: 'review', lane: 'p_1' });
    expect(cellOf(document.getElementById('d'))).toEqual({ col: 'done', lane: null });
    expect(cellOf(document.getElementById('h'))).toBeNull();
    expect(cellOf(null)).toBeNull();
  });

  it('a point in the lane row below a short cell counts for the cell of that column', () => {
    document.body.innerHTML = `<section class="lane" data-lane="p_1"><div class="lrow" id="row"><div class="cell" data-col="todo"></div><div class="cell" data-col="review"></div></div></section>`;
    const [a, b] = [...document.querySelectorAll<HTMLElement>('.cell')];
    a!.getBoundingClientRect = () => ({ left: 0, right: 100, top: 0, bottom: 40 }) as DOMRect;
    b!.getBoundingClientRect = () => ({ left: 100, right: 200, top: 0, bottom: 40 }) as DOMRect;
    const row = document.getElementById('row');
    expect(cellOf(row, 150)).toEqual({ col: 'review', lane: 'p_1' });
    expect(cellOf(row, 20)).toEqual({ col: 'todo', lane: 'p_1' });
    expect(cellOf(row, 300)).toBeNull();
    expect(cellOf(row)).toBeNull();
  });

  it('edge speed: faster nearer the edge, 0 in the middle', () => {
    expect(edgeSpeed(500, 0, 1000)).toBe(0);
    expect(edgeSpeed(0, 0, 1000)).toBe(-20);
    expect(edgeSpeed(1000, 0, 1000)).toBe(20);
    expect(edgeSpeed(-30, 0, 1000)).toBe(-20); // above the scroller: full speed
    expect(edgeSpeed(28, 0, 1000)).toBe(-10);
  });

  it('auto-scroll waits until the pointer is brought to an edge (not the edge the card was picked up at)', () => {
    const e = edgeScroller();
    expect(e.speed('0y', 990, 0, 1000)).toBe(0); // first frame: picked up near the bottom
    e.prime();
    expect(e.speed('0y', 990, 0, 1000)).toBe(0); // still there: quiet
    expect(e.speed('0y', 5, 0, 1000)).toBeLessThan(0); // the other edge scrolls at once
    expect(e.speed('0y', 500, 0, 1000)).toBe(0);
    expect(e.speed('0y', 990, 0, 1000)).toBeGreaterThan(0); // left the zone and came back: scrolls
  });
});
