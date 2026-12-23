// The ECharts runtime with only what the Usage page draws. Loaded with import() when the page opens, so no other page
// carries it. SVG: the colours stay CSS variables, and a change of theme needs no redraw.
import { CustomChart } from 'echarts/charts';
import { GridComponent } from 'echarts/components';
import { type EChartsCoreOption, init, use as register } from 'echarts/core';
import { SVGRenderer } from 'echarts/renderers';

register([CustomChart, GridComponent, SVGRenderer]);

export type Bars = {
  /** Moves every segment from where it is to its new place. */
  set: (o: EChartsCoreOption) => void;
  resize: () => void;
  dispose: () => void;
};

export function mount(el: HTMLElement): Bars {
  const chart = init(el, undefined, { renderer: 'svg' });
  return {
    set: (o) => chart.setOption(o, { replaceMerge: ['series'] }),
    resize: () => chart.resize(),
    dispose: () => chart.dispose(),
  };
}
