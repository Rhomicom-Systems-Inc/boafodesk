/** Space above the first page and between pages, in CSS pixels. */
export const PAGE_GAP = 12;
/** Space left and right of a page when fitting it to the window. */
export const PAGE_SIDE_MARGIN = 16;
/** pdf.js draws one PDF point as this many CSS pixels at 100%. */
export const POINTS_TO_CSS = 96 / 72;

export interface PageSize {
  /** Page size at 100% zoom in CSS pixels. */
  readonly width: number;
  readonly height: number;
}

/**
 * Where each page sits in the scrolling column. A page's region starts at
 * `top - PAGE_GAP`, so the gap above a page counts as that page: scrolling to
 * the very top of a page's region still names that page.
 */
export class PageColumn {
  private sizes: PageSize[];
  private tops: number[] = [];
  private total = 0;
  private zoomLevel = 1;

  constructor(count: number, defaultSize: PageSize) {
    this.sizes = Array.from({ length: count }, () => defaultSize);
    this.relayout();
  }

  get count(): number {
    return this.sizes.length;
  }

  /** Total height of the column. */
  get height(): number {
    return this.total;
  }

  get zoom(): number {
    return this.zoomLevel;
  }

  setZoom(zoom: number): void {
    this.zoomLevel = zoom;
    this.relayout();
  }

  /** Sets the sizes of several pages at once and lays the column out again. */
  setSizes(updates: ReadonlyMap<number, PageSize>): void {
    for (const [index, size] of updates) {
      if (index >= 0 && index < this.sizes.length) this.sizes[index] = size;
    }
    this.relayout();
  }

  size(index: number): PageSize {
    return this.sizes[index] ?? { width: 0, height: 0 };
  }

  /** Size of a page as drawn at the current zoom. */
  scaledWidth(index: number): number {
    return this.size(index).width * this.zoomLevel;
  }

  scaledHeight(index: number): number {
    return this.size(index).height * this.zoomLevel;
  }

  widest(): number {
    let widest = 0;
    for (const size of this.sizes) widest = Math.max(widest, size.width * this.zoomLevel);
    return widest;
  }

  /** Distance from the top of the column to the top of a page. */
  top(index: number): number {
    return this.tops[index] ?? this.total;
  }

  /** The page whose region holds the vertical position `y`. */
  pageAt(y: number): number {
    if (this.tops.length === 0) return 0;
    let low = 0;
    let high = this.tops.length - 1;
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if ((this.tops[middle] ?? 0) - PAGE_GAP <= y) low = middle;
      else high = middle - 1;
    }
    return low;
  }

  /** The page at the top of a window scrolled to `scrollTop`, and how far down it the top is (0 to 1). */
  anchorAt(scrollTop: number): { index: number; fraction: number } {
    const index = this.pageAt(scrollTop);
    const height = this.scaledHeight(index);
    if (height <= 0) return { index, fraction: 0 };
    const fraction = (scrollTop - this.top(index)) / height;
    return { index, fraction: Math.min(1, Math.max(0, fraction)) };
  }

  /** The scroll position that puts `fraction` of a page at the top of the window. */
  scrollFor(index: number, fraction: number): number {
    const clamped = Math.min(this.sizes.length - 1, Math.max(0, index));
    if (fraction <= 0) return Math.max(0, this.top(clamped) - PAGE_GAP);
    return Math.max(0, this.top(clamped) + fraction * this.scaledHeight(clamped));
  }

  /** Pages that overlap the vertical range, as first and last index. */
  visibleRange(from: number, to: number): { first: number; last: number } {
    return { first: this.pageAt(from), last: this.pageAt(Math.max(from, to)) };
  }

  private relayout(): void {
    let y = PAGE_GAP;
    this.tops = this.sizes.map((size) => {
      const top = y;
      y += size.height * this.zoomLevel + PAGE_GAP;
      return top;
    });
    this.total = y;
  }
}

/** The zoom that makes the page fit the window's width, or the whole page fit. */
export function fitZoom(
  mode: 'fit-width' | 'fit-page',
  view: { width: number; height: number },
  page: PageSize,
): number {
  if (page.width <= 0 || page.height <= 0) return 1;
  const availableWidth = view.width - 2 * PAGE_SIDE_MARGIN;
  const availableHeight = view.height - 2 * PAGE_GAP;
  if (availableWidth <= 0 || availableHeight <= 0) return 1;
  const byWidth = availableWidth / page.width;
  return mode === 'fit-width' ? byWidth : Math.min(byWidth, availableHeight / page.height);
}
