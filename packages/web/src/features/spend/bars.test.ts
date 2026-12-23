import { type BarsInput, barsOption, type Drawn, segment } from './bars';
import type { Col, Series } from './chart';

const G = { x: 56, y: 10, width: 900, height: 250 };
const ALL: Series[] = ['a', 'b'].map((id, slot) => ({ id, label: id, slot, value: 1 }));
const part = (k: number) => ({ cost: k, plan: k / 10, tokens: k * 1000 });
const col = (id: string, a = 4, b = 2): Col => ({ id, label: id, title: id, parts: { a: part(a), b: part(b) } });
const DAYS = Array.from({ length: 30 }, (_, n) => col(new Date(Date.UTC(2026, 10, 24 + n)).toISOString().slice(0, 10), n + 1));
const HOURS = Array.from({ length: 24 }, (_, n) => col(String(n)));
const input = (over: Partial<BarsInput>): BarsInput => ({
  cols: DAYS, all: ALL, measure: 'cost', hidden: new Set(), focus: null, narrow: false, still: false, ...over,
});
type Shape = { x: number; y: number; width: number; height: number; r: number | number[] };
type Rect = { shape: Shape; enterFrom: { shape: Shape }; style: { opacity: number } };
type Raw = { id: string; data: { name: string }[]; renderItem: (p: unknown) => Rect };
/** Draws a chain of inputs, one after the other; the last step's segments by series and column. */
function draw(...steps: Partial<BarsInput>[]) {
  let was: Drawn | null = null;
  let series: Raw[] = [];
  for (const s of steps) {
    const { option, drawn }: ReturnType<typeof barsOption> = barsOption(input(s), was);
    was = drawn;
    series = option.series as Raw[];
  }
  const at = (id: string, name: string) => {
    const s = series.find((x) => x.id === id)!;
    return s.renderItem({ dataIndexInside: s.data.findIndex((d) => d.name === name), coordSys: G });
  };
  return { at, names: series[0]!.data.map((d) => d.name), drawn: was! };
}
const near = (a: Shape, b: Omit<Shape, 'r'>) => {
  for (const k of ['x', 'y', 'width', 'height'] as const) expect(a[k]).toBeCloseTo(b[k], 6);
};
const last = DAYS[29]!.id;

describe('the usage chart moves only its data', () => {
  it('another measure keeps every column in place and gives it a new height', () => {
    const a = draw({}).at('a', last).shape;
    const b = draw({}, { measure: 'tokens' }).at('a', last).shape;
    expect([b.x, b.width]).toEqual([a.x, a.width]);
    expect(b.height).toBeGreaterThan(0);
    expect(draw({}, { measure: 'tokens' }).names).toEqual(DAYS.map((d) => d.id));
  });

  it('the first drawing rises from the axis as whole columns', () => {
    const { at } = draw({});
    for (const id of ['a', 'b']) expect(at(id, last).enterFrom.shape).toMatchObject({ y: G.y + G.height, height: 0 });
  });

  it('fewer days zoom in: the days that leave slide out at the left', () => {
    const { at, names } = draw({}, { cols: DAYS.slice(-7) });
    expect(names).toHaveLength(30);
    expect(at('a', last).shape.width).toBe(24);
    const gone = at('a', DAYS[22]!.id).shape;
    expect(gone.x + gone.width).toBeLessThan(G.x);
    expect(gone.height).toBeGreaterThan(0);
  });

  it('more days zoom out: a new day comes from where it was outside the smaller range', () => {
    const { at, drawn } = draw({ cols: DAYS.slice(-7) }, {});
    const id = DAYS[0]!.id;
    near(at('a', id).enterFrom.shape, segment(G, drawn.from!, id, 0, 1));
    expect(at('a', id).enterFrom.shape.x).toBeLessThan(G.x);
    expect(at('a', id).shape.x).toBeGreaterThan(G.x);
  });

  it('a day and its hours are different columns: one sinks where it stood, the other rises', () => {
    const { at } = draw({}, { cols: HOURS });
    const day = at('a', last).shape;
    expect(day).toMatchObject({ y: G.y + G.height, height: 0, x: draw({}).at('a', last).shape.x });
    expect(at('a', '5').enterFrom.shape).toMatchObject({ y: G.y + G.height, height: 0 });
  });

  it('drawing the same columns again, as a hovered legend does, does not cut the move short', () => {
    const { at, names } = draw({}, { cols: DAYS.slice(-7) }, { cols: DAYS.slice(-7), focus: 'b' });
    expect(names).toHaveLength(30);
    expect([at('a', last).style.opacity, at('b', last).style.opacity]).toEqual([0.22, 1]);
  });

  it('the topmost visible model has the round end', () => {
    expect(draw({}).at('b', last).shape.r).toEqual([4, 4, 0, 0]);
    const { at } = draw({}, { hidden: new Set(['b']) });
    expect(at('a', last).shape.r).toEqual([4, 4, 0, 0]);
    expect(at('b', last).shape.height).toBe(0);
  });
});
