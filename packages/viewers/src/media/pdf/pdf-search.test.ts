import { describe, expect, it } from 'vitest';
import { PdfSearch, type SearchDocument } from './pdf-search';

function document(pages: string[][]): SearchDocument & { reads: number[] } {
  const reads: number[] = [];
  return {
    reads,
    numPages: pages.length,
    getPage: async (number) => ({
      getTextContent: async () => {
        reads.push(number);
        return { items: (pages[number - 1] ?? []).map((str) => ({ str, hasEOL: false })) };
      },
    }),
  };
}

describe('PdfSearch', () => {
  it('finds matches on every page in order and reports progress', async () => {
    const doc = document(
      Array.from({ length: 20 }, (_unused, i) => (i % 5 === 0 ? ['a needle here'] : ['nothing'])),
    );
    const progress: number[] = [];
    const matches = await new PdfSearch(doc).run('needle', false, (_found, scanned) =>
      progress.push(scanned),
    );
    expect(matches?.map((match) => match.page)).toEqual([0, 5, 10, 15]);
    expect(progress[progress.length - 1]).toBe(20);
    expect(progress.length).toBeGreaterThan(1);
  });

  it('reads each page once for several searches', async () => {
    const doc = document([['one two'], ['two three']]);
    const search = new PdfSearch(doc);
    await search.run('one', false, () => undefined);
    await search.run('three', false, () => undefined);
    expect(doc.reads).toEqual([1, 2]);
  });

  it('returns null when a newer search or a cancel replaces it', async () => {
    const doc = document(Array.from({ length: 30 }, () => ['needle']));
    const search = new PdfSearch(doc);
    const first = search.run('needle', false, () => search.cancel());
    expect(await first).toBeNull();
  });

  it('returns no matches for a blank query without reading pages', async () => {
    const doc = document([['text']]);
    expect(await new PdfSearch(doc).run('  ', false, () => undefined)).toEqual([]);
    expect(doc.reads).toEqual([]);
  });
});
