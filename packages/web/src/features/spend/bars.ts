// The ECharts option of the Usage page's stacked columns, as a pure function (the runtime is echarts-bars.ts).
import type { EChartsCoreOption } from 'echarts/core';

import { type Col, color, type Measure, OTHER, type Series, ticks,tickText } from './chart';

/** Where the plot sits inside the chart's box, in px: the hover columns over it use the same numbers. */
export const PLOT = { left: 56, right: 4, top: 10, bottom: 38, height: 300 };

export type BarsInput = {
  cols: Col[];
  /** Every model of the range in colour order, whatever the measure: a series keeps its place, so a switch morphs. */
  all: Series[];
  measure: Measure;
  hidden: ReadonlySet<string>;
  focus: string | null;
  /** Every bar at zero: where a row of bars rises from. */
  floor?: boolean;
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

export function barsOption(x: BarsInput): EChartsCoreOption {
  const { values, sums } = sumsOf(x);
  const marks = ticks(Math.max(0, ...sums));
  const top = marks[marks.length - 1] || 1;
  const plot = PLOT.height - PLOT.top - PLOT.bottom;
  const every = x.cols.length > 24 ? 3 : x.cols.length > 12 ? 2 : 1;
  // the topmost visible segment of each column carries the rounded end
  const crown = x.cols.map((_, n) => {
    for (let s = values.length - 1; s >= 0; s -= 1) if (values[s]![n]! > 0) return s;
    return -1;
  });
  return {
    animation: !x.still,
    animationDurationUpdate: 460,
    animationEasingUpdate: 'cubicOut',
    // one column after the other from the left, the whole row within a quarter of a second
    animationDelayUpdate: (n: number) => (n * 240) / Math.max(1, x.cols.length),
    grid: { left: x.narrow ? 46 : PLOT.left, right: PLOT.right, top: PLOT.top, bottom: PLOT.bottom },
    xAxis: {
      type: 'category',
      data: x.cols.map((c) => c.id),
      axisTick: { show: false },
      axisLine: { show: false },
      axisLabel: {
        interval: (n: number) => n % every === 0,
        formatter: (_: string, n: number) => x.cols[n]?.label ?? '',
        color: 'var(--sf-ter)',
        fontSize: 11,
        lineHeight: 15,
        margin: 8,
      },
    },
    yAxis: {
      type: 'value',
      min: 0,
      max: top,
      interval: marks.length > 1 ? marks[1] : 1,
      axisLabel: {
        formatter: (v: number) => tickText(v, x.measure),
        color: 'var(--sf-ter)',
        fontSize: 11,
      },
      splitLine: { lineStyle: { color: 'var(--sf-line)', opacity: 0.6 } },
    },
    series: x.all.map((s, k) => ({
      id: s.id,
      name: s.label,
      type: 'bar',
      stack: 'all',
      barMaxWidth: 24,
      barWidth: '70%',
      silent: true,
      itemStyle: {
        color: color(s.slot),
        opacity: x.focus && x.focus !== s.id ? 0.22 : 1,
      },
      data: x.cols.map((c, n) => {
        const v = values[k]![n]!;
        return {
          // the column's own name: a day keeps its bar when the range around it changes
          name: c.id,
          value: x.floor ? 0 : v,
          itemStyle: {
            // 2 px of the card's colour between two models; none where a segment is too thin to give any away
            borderColor: 'var(--sf-card)',
            borderWidth: (v / top) * plot > 5 ? 2 : 0,
            borderRadius: crown[n] === k ? [4, 4, 0, 0] : 0,
          },
        };
      }),
    })),
  };
}
