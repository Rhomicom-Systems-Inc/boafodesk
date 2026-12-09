/**
 * The small surface the dashboard needs from a chart library. The real
 * implementation (uplot-plot.ts) needs a canvas, so tests inject a fake.
 */
export interface PlotColors {
  readonly text: string;
  readonly grid: string;
  readonly download: string;
  readonly upload: string;
  readonly latency: string;
}

export interface PlotSeriesSpec {
  readonly label: string;
  readonly color: 'download' | 'upload' | 'latency';
  /** "mbps" is the left axis, "ms" the right axis. */
  readonly scale: 'mbps' | 'ms';
  /** Dash pattern, so series differ by more than color. Empty is solid. */
  readonly dash: readonly number[];
}

export interface PlotSpec {
  readonly height: number;
  readonly colors: PlotColors;
  readonly series: readonly PlotSeriesSpec[];
  readonly mbpsAxisLabel: string;
  readonly msAxisLabel: string;
  readonly legendHost?: HTMLElement;
}

export interface PlotHandle {
  setData(x: readonly number[], series: readonly (readonly (number | null)[])[]): void;
  resize(width: number, height: number): void;
  destroy(): void;
}

export type PlotFactory = (host: HTMLElement, spec: PlotSpec) => PlotHandle;
