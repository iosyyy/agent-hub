// The ECharts runtime with only what the Usage page draws. Loaded with import() when the page opens, so no other page
// carries it. SVG: the colours stay CSS variables, and a change of theme needs no redraw.
import { BarChart } from 'echarts/charts';
import { GridComponent } from 'echarts/components';
import { type EChartsCoreOption, init, use as register } from 'echarts/core';
import { SVGRenderer } from 'echarts/renderers';

register([BarChart, GridComponent, SVGRenderer]);

export type Bars = {
  /** Moves every bar to its new place. With `floor` (the same columns, all empty) the bars rise from the axis: each
   *  column as one piece, which a stack that enters on its own does not do. */
  set: (o: EChartsCoreOption, floor?: EChartsCoreOption) => void;
  resize: () => void;
  dispose: () => void;
};

export function mount(el: HTMLElement): Bars {
  const chart = init(el, undefined, { renderer: 'svg' });
  return {
    set: (o, floor) => {
      if (floor) chart.setOption({ ...floor, animation: false }, { notMerge: true });
      chart.setOption(o, { replaceMerge: ['series'] });
    },
    resize: () => chart.resize(),
    dispose: () => chart.dispose(),
  };
}
