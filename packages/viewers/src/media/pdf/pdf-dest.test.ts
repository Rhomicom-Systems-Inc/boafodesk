import { describe, expect, it } from 'vitest';
import {
  OUTLINE_MAX_ENTRIES,
  loadOutlineSymbols,
  resolveDestination,
  type DestinationSource,
  type OutlineNode,
} from './pdf-dest';

const pageRefs = [{ num: 10 }, { num: 20 }, { num: 30 }];

function source(overrides: Partial<DestinationSource> = {}): DestinationSource {
  return {
    getDestination: async (id) => (id === 'chapter' ? [pageRefs[1], { name: 'Fit' }] : null),
    getPageIndex: async (ref) => pageRefs.findIndex((candidate) => candidate === ref),
    getPage: async () => ({ view: [0, 0, 612, 792] }),
    getOutline: async () => null,
    ...overrides,
  };
}

describe('resolveDestination', () => {
  it('resolves a page reference and a named destination', async () => {
    expect(await resolveDestination(source(), [pageRefs[2], { name: 'Fit' }], 3)).toEqual({
      page: 3,
    });
    expect(await resolveDestination(source(), 'chapter', 3)).toEqual({ page: 2 });
  });

  it('turns a position into a fraction from the top', async () => {
    const location = await resolveDestination(
      source(),
      [pageRefs[0], { name: 'XYZ' }, 0, 594, 0],
      3,
    );
    expect(location).toEqual({ page: 1, top: 0.25 });
    const fitH = await resolveDestination(source(), [pageRefs[0], { name: 'FitH' }, 792], 3);
    expect(fitH).toEqual({ page: 1 });
  });

  it('accepts a page number and rejects what is out of range or unknown', async () => {
    expect(await resolveDestination(source(), [1, { name: 'Fit' }], 3)).toEqual({ page: 2 });
    expect(await resolveDestination(source(), [5, { name: 'Fit' }], 3)).toBeNull();
    expect(await resolveDestination(source(), 'missing', 3)).toBeNull();
    expect(await resolveDestination(source(), [], 3)).toBeNull();
    expect(await resolveDestination(source(), ['text'], 3)).toBeNull();
    expect(await resolveDestination(source(), null, 3)).toBeNull();
  });
});

describe('loadOutlineSymbols', () => {
  const node = (
    title: string,
    dest: OutlineNode['dest'],
    items: OutlineNode[] = [],
  ): OutlineNode => ({
    title,
    dest,
    items,
  });

  it('makes a flat list with levels, keeping the children of an entry that goes nowhere', async () => {
    const outline = [
      node('One', [pageRefs[0], { name: 'Fit' }]),
      node('', null, [node('Nested', 'chapter')]),
    ];
    const symbols = await loadOutlineSymbols(
      source({ getOutline: async () => outline }),
      3,
      'Untitled',
    );
    expect(symbols).toEqual([
      { name: 'One', level: 1, kind: 'heading', location: { page: 1 } },
      { name: 'Nested', level: 2, kind: 'heading', location: { page: 2 } },
    ]);
  });

  it('names an entry with no title', async () => {
    const outline = [node('  ', [pageRefs[0], { name: 'Fit' }])];
    const symbols = await loadOutlineSymbols(
      source({ getOutline: async () => outline }),
      3,
      'Untitled',
    );
    expect(symbols[0]?.name).toBe('Untitled');
  });

  it('returns nothing without an outline and caps a huge one', async () => {
    expect(await loadOutlineSymbols(source(), 3, 'Untitled')).toEqual([]);
    const many = Array.from({ length: OUTLINE_MAX_ENTRIES + 50 }, (_unused, i) =>
      node(`Entry ${i}`, [pageRefs[0], { name: 'Fit' }]),
    );
    const symbols = await loadOutlineSymbols(
      source({ getOutline: async () => many }),
      3,
      'Untitled',
    );
    expect(symbols).toHaveLength(OUTLINE_MAX_ENTRIES);
  });

  it('skips a destination that throws', async () => {
    const outline = [node('Broken', 'chapter'), node('Fine', [pageRefs[0], { name: 'Fit' }])];
    const failing = source({
      getOutline: async () => outline,
      getDestination: async () => {
        throw new Error('bad destination');
      },
    });
    const symbols = await loadOutlineSymbols(failing, 3, 'Untitled');
    expect(symbols.map((symbol) => symbol.name)).toEqual(['Fine']);
  });
});
