import { describe, expect, it } from 'vitest';
import { PAGE_GAP, PageColumn, fitZoom } from './pdf-layout';

const PAGE = { width: 600, height: 800 };

describe('PageColumn', () => {
  it('places pages one under another with a gap', () => {
    const column = new PageColumn(3, PAGE);
    expect(column.top(0)).toBe(PAGE_GAP);
    expect(column.top(1)).toBe(PAGE_GAP + 800 + PAGE_GAP);
    expect(column.height).toBe(PAGE_GAP + 3 * (800 + PAGE_GAP));
  });

  it('scales with zoom', () => {
    const column = new PageColumn(2, PAGE);
    column.setZoom(0.5);
    expect(column.scaledHeight(0)).toBe(400);
    expect(column.top(1)).toBe(PAGE_GAP + 400 + PAGE_GAP);
  });

  it('finds the page at a position, counting the gap above a page as that page', () => {
    const column = new PageColumn(3, PAGE);
    expect(column.pageAt(0)).toBe(0);
    expect(column.pageAt(column.top(1) - PAGE_GAP)).toBe(1);
    expect(column.pageAt(column.top(1) - PAGE_GAP - 1)).toBe(0);
    expect(column.pageAt(1e9)).toBe(2);
  });

  it('turns a scroll position into a page and fraction and back', () => {
    const column = new PageColumn(4, PAGE);
    const scroll = column.top(2) + 200;
    const anchor = column.anchorAt(scroll);
    expect(anchor.index).toBe(2);
    expect(anchor.fraction).toBeCloseTo(0.25);
    expect(column.scrollFor(anchor.index, anchor.fraction)).toBeCloseTo(scroll);
    expect(column.scrollFor(2, 0)).toBe(column.top(2) - PAGE_GAP);
  });

  it('keeps the anchor when pages differ in size', () => {
    const column = new PageColumn(3, PAGE);
    column.setSizes(new Map([[1, { width: 300, height: 400 }]]));
    expect(column.size(1).height).toBe(400);
    expect(column.top(2)).toBe(PAGE_GAP + 800 + PAGE_GAP + 400 + PAGE_GAP);
    expect(column.widest()).toBe(600);
  });

  it('lists the pages in a range', () => {
    const column = new PageColumn(10, PAGE);
    const range = column.visibleRange(column.top(3), column.top(5));
    expect(range).toEqual({ first: 3, last: 5 });
  });
});

describe('fitZoom', () => {
  it('fits the width or the whole page', () => {
    const view = { width: 632, height: 424 };
    expect(fitZoom('fit-width', view, PAGE)).toBeCloseTo(1);
    expect(fitZoom('fit-page', view, PAGE)).toBeCloseTo(400 / 800);
  });

  it('falls back to 1 when there is no room', () => {
    expect(fitZoom('fit-width', { width: 10, height: 10 }, PAGE)).toBe(1);
  });
});
