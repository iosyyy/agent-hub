// The ECharts option of the Usage page's stacked columns, as pure functions (the runtime is echarts-bars.ts).
//
// Only the data moves (design 2026-12-23): another measure takes every segment from its old height to the new one, another
// number of days zooms the time axis, and only a day opened on its hours (other columns altogether) sinks and rises. The
// segments are a custom series because ECharts' own bars let a new stack rise in pieces, each from its own foot.
import type { EChartsCoreOption } from 'echarts/core';

import { type Col, color, type Measure, OTHER, type Series, ticks, tickText } from './chart';

/** Where the plot sits inside the chart's box, in px: the hover columns over it use the same numbers. */
export const PLOT = { left: 56, right: 4, top: 10, bottom: 38, height: 300 };
export const MOVE_MS = 500;

export type BarsInput = {
  cols: Col[];
  /** Every model of the range in colour order, whatever the measure: a series keeps its place, so a switch morphs. */
  all: Series[];
  measure: Measure;
  hidden: ReadonlySet<string>;
  focus: string | null;
  narrow: boolean;
  still: boolean;
};

export function sumsOf({ cols, all, measure, hidden }: Pick<BarsInput, 'cols' | 'all' | 'measure' | 'hidden'>) {
  const known = new Set(all.map((s) => s.id));
  // values[series][column]
  const values = all.map((s) =>
    cols.map((c) => {
      if (hidden.has(s.id)) return 0;
      if (s.id !== OTHER) return c.parts[s.id]?.[measure] ?? 0;
      return Object.entries(c.parts).reduce((n, [m, p]) => (known.has(m) ? n : n + p[measure]), 0);
    }),
  );
  const sums = cols.map((_, n) => values.reduce((a, v) => a + v[n]!, 0));
  return { values, sums };
}

type Scale = { days: boolean; first: number; n: number; top: number };
/** What is drawn: its scale, the scale it moved from, and the columns that left in that move. */
export type Drawn = { scale: Scale; from: Scale | null; cols: Col[]; gone: Col[] };
type Area = { x: number; y: number; width: number; height: number };
type Item = { dataIndexInside: number; coordSys: Area };

const isDay = (id: string): boolean => id.includes('-');
/** A column's place in time: the day's number, or the hour. */
const place = (id: string): number => (isDay(id) ? Math.round(Date.parse(`${id}T00:00:00Z`) / 86_400_000) : Number(id));
const middle = (g: Area, s: Scale, id: string): number => g.x + (g.width / s.n) * (place(id) - s.first + 0.5);

/** One segment from `lo` to `hi` on a scale; a column outside it lands outside the plot, where it is clipped. */
export function segment(g: Area, s: Scale, id: string, lo: number, hi: number) {
  const width = Math.min(24, (g.width / s.n) * 0.7);
  const y = (v: number) => g.y + g.height * (1 - v / s.top);
  const height = y(lo) - y(hi);
  const gap = height > 5 ? 1 : 0; // 2 px between two models; none where a segment is too thin to give any away
  return { x: middle(g, s, id) - width / 2, y: y(hi) + gap, width, height: Math.max(0, height - 2 * gap) };
}

export function barsOption(x: BarsInput, was: Drawn | null): { option: EChartsCoreOption; drawn: Drawn } {
  const marks = ticks(Math.max(0, ...sumsOf(x).sums));
  const ids = new Set(x.cols.map((c) => c.id));
  const first = x.cols[0]?.id ?? '';
  const scale: Scale = {
    days: isDay(first),
    first: place(first),
    n: Math.max(1, x.cols.length),
    top: marks[marks.length - 1] || 1,
  };
  // the same columns: whatever still slides out keeps doing so
  const stays = was !== null && was.cols.length === ids.size && was.cols.every((c) => ids.has(c.id));
  const from = stays ? was.from : (was?.scale ?? null);
  const gone = stays ? was.gone : (was?.cols ?? []).filter((c) => !ids.has(c.id));
  const zoom = from !== null && from.days && scale.days;
  const set = [...x.cols, ...gone];
  const { values } = sumsOf({ ...x, cols: set });
  const low = set.map(() => 0);
  // the topmost visible segment of each column carries the rounded end
  const crown = set.map((_, n) => {
    for (let s = values.length - 1; s >= 0; s -= 1) if (values[s]![n]! > 0) return s;
    return -1;
  });
  const every = scale.n > 24 ? 3 : scale.n > 12 ? 2 : 1;
  const out = (n: number) => n >= x.cols.length;
  const names = set.map((c, n) => ({ name: c.id, value: [n] }));
  const common = { type: 'custom', silent: true, encode: { x: -1, y: -1 } };

  const bars = x.all.map((s, k) => {
    const spans = set.map((_, n): [number, number] => {
      const lo = low[n]!;
      low[n] = lo + values[k]![n]!;
      return [lo, low[n]!];
    });
    return {
      ...common,
      id: s.id,
      name: s.label,
      clip: true,
      data: names.map((d, n) => ({ ...d, value: [n, ...spans[n]!] })),
      renderItem: ({ dataIndexInside: n, coordSys: g }: Item) => {
        const { id } = set[n]!;
        const [lo, hi] = spans[n]!;
        const flat = (b: Area): Area => ({ ...b, y: g.y + g.height, height: 0 });
        const there = segment(g, out(n) && !zoom && from ? from : scale, id, lo, hi);
        return {
          type: 'rect',
          transition: ['shape'],
          shape: { ...(out(n) && !zoom ? flat(there) : there), r: crown[n] === k ? [4, 4, 0, 0] : 0 },
          enterFrom: { shape: zoom ? segment(g, from!, id, lo, hi) : flat(there) },
          style: { fill: color(s.slot), opacity: x.focus && x.focus !== s.id ? 0.22 : 1 },
        };
      },
    };
  });
  // the text under a column moves with it; the axis' own labels would swap places instead
  const labels = {
    ...common,
    id: ' labels',
    clip: false,
    data: names,
    renderItem: ({ dataIndexInside: n, coordSys: g }: Item) => {
      const { id, label } = set[n]!;
      return {
        type: 'text',
        x: middle(g, out(n) && !zoom && from ? from : scale, id),
        y: g.y + g.height + 8,
        transition: ['x'],
        enterFrom: { x: middle(g, zoom ? from! : scale, id), style: { opacity: 0 } },
        style: {
          text: label,
          align: 'center',
          fill: 'var(--sf-ter)',
          font: '11px sans-serif',
          lineHeight: 15,
          opacity: !out(n) && n % every === 0 ? 1 : 0,
          transition: ['opacity'],
        },
      };
    },
  };
  return {
    drawn: { scale, from, cols: x.cols, gone },
    option: {
      animation: !x.still,
      animationDuration: MOVE_MS,
      animationDurationUpdate: MOVE_MS,
      animationEasing: 'cubicInOut',
      animationEasingUpdate: 'cubicInOut',
      grid: { left: x.narrow ? 46 : PLOT.left, right: PLOT.right, top: PLOT.top, bottom: PLOT.bottom },
      xAxis: {
        type: 'category',
        data: x.cols.map((c) => c.id),
        axisTick: { show: false },
        axisLine: { show: false },
        axisLabel: { show: false },
      },
      yAxis: {
        type: 'value',
        min: 0,
        max: scale.top,
        interval: marks.length > 1 ? marks[1] : 1,
        axisLabel: { formatter: (v: number) => tickText(v, x.measure), color: 'var(--sf-ter)', fontSize: 11 },
        splitLine: { lineStyle: { color: 'var(--sf-line)', opacity: 0.6 } },
      },
      series: [...bars, labels],
    },
  };
}
