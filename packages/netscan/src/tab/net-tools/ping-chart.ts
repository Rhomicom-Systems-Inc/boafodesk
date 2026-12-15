import { PING_CHART_POINTS } from './stats';

const SVG = 'http://www.w3.org/2000/svg';
const WIDTH = 600;
const HEIGHT = 120;
const PAD = 8;

function svg<K extends keyof SVGElementTagNameMap>(
  tag: K,
  attributes: Record<string, string>,
): SVGElementTagNameMap[K] {
  const node = document.createElementNS(SVG, tag);
  for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
  return node;
}

/**
 * The last round-trip times as a line. A lost echo breaks the line and gets
 * a mark at the bottom. Colors come from CSS classes, so the theme decides.
 * `label` is the text alternative for screen readers.
 */
export function pingChart(samples: readonly (number | null)[], label: string): SVGSVGElement {
  const chart = svg('svg', {
    class: 'kd-nettools-chart',
    viewBox: `0 0 ${WIDTH} ${HEIGHT}`,
    role: 'img',
    'aria-label': label,
    preserveAspectRatio: 'none',
  });
  chart.append(
    svg('line', {
      class: 'kd-nettools-chart-axis',
      x1: String(PAD),
      y1: String(HEIGHT - PAD),
      x2: String(WIDTH - PAD),
      y2: String(HEIGHT - PAD),
    }),
  );
  const top = Math.max(1, ...samples.map((sample) => sample ?? 0));
  const x = (index: number): number => PAD + (index * (WIDTH - 2 * PAD)) / (PING_CHART_POINTS - 1);
  const y = (ms: number): number => HEIGHT - PAD - (ms / top) * (HEIGHT - 2 * PAD);

  let segment: string[] = [];
  const flush = (): void => {
    if (segment.length > 1) {
      chart.append(svg('polyline', { class: 'kd-nettools-chart-line', points: segment.join(' ') }));
    }
    segment = [];
  };
  samples.forEach((sample, index) => {
    if (sample === null) {
      flush();
      chart.append(
        svg('line', {
          class: 'kd-nettools-chart-lost',
          x1: String(x(index)),
          y1: String(HEIGHT - PAD),
          x2: String(x(index)),
          y2: String(PAD),
        }),
      );
      return;
    }
    segment.push(`${x(index).toFixed(1)},${y(sample).toFixed(1)}`);
    chart.append(
      svg('circle', {
        class: 'kd-nettools-chart-dot',
        cx: x(index).toFixed(1),
        cy: y(sample).toFixed(1),
        r: '2',
      }),
    );
  });
  flush();
  return chart;
}
