import uPlot from 'uplot';
import type { PlotFactory, PlotSpec } from './plot';
import 'uplot/dist/uPlot.min.css';

/** Line width in pixels. */
const LINE_WIDTH = 2;

function buildOptions(host: HTMLElement, spec: PlotSpec): uPlot.Options {
  const axisBase = {
    stroke: spec.colors.text,
    grid: { stroke: spec.colors.grid, width: 1 },
    ticks: { stroke: spec.colors.grid, width: 1 },
  };
  const hasMs = spec.series.some((series) => series.scale === 'ms');
  return {
    width: Math.max(host.clientWidth, 240),
    height: spec.height,
    ...(spec.legendHost
      ? {
          legend: {
            mount: (_u, el) => {
              spec.legendHost?.append(el);
            },
          },
        }
      : {}),
    scales: {
      mbps: { range: (_u, min, max) => [0, Math.max(max, min + 1) * 1.1] },
      ms: { range: (_u, min, max) => [0, Math.max(max, min + 1) * 1.1] },
    },
    axes: [
      { ...axisBase },
      {
        ...axisBase,
        scale: 'mbps',
        label: spec.mbpsAxisLabel,
        size: 46,
        labelSize: 16,
        labelGap: 4,
      },
      ...(hasMs
        ? [
            {
              ...axisBase,
              scale: 'ms',
              side: 1 as const,
              label: spec.msAxisLabel,
              size: 46,
              labelSize: 16,
              labelGap: 4,
              grid: { show: false },
            },
          ]
        : []),
    ],
    series: [
      {},
      ...spec.series.map((series): uPlot.Series => ({
        label: series.label,
        scale: series.scale,
        stroke: spec.colors[series.color],
        width: LINE_WIDTH,
        dash: [...series.dash],
        points: { show: false },
      })),
    ],
  };
}

export const createUPlot: PlotFactory = (host, spec) => {
  const plot = new uPlot(buildOptions(host, spec), [[], ...spec.series.map(() => [])], host);
  return {
    setData(x, series) {
      plot.setData([[...x], ...series.map((values) => [...values])] as uPlot.AlignedData);
    },
    resize(width, height) {
      plot.setSize({ width, height });
    },
    destroy() {
      plot.destroy();
    },
  };
};
