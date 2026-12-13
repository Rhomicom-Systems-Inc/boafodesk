import { findInPage, indexPage, type FindMatch, type PageIndex, type PageText } from './pdf-find';

/** The part of a pdf.js document that searching needs. */
export interface SearchDocument {
  readonly numPages: number;
  getPage(pageNumber: number): Promise<SearchPage>;
}

export interface SearchPage {
  getTextContent(): Promise<{ items: readonly object[] }>;
}

/** Pages are read this many at a time, then the search lets the window draw. */
const PAGES_PER_TURN = 8;

/**
 * Finds text in the whole document. It reads the text of each page once and
 * keeps it, so changing the query again does not read the file again. A new
 * search stops the one before it.
 */
export class PdfSearch {
  private readonly indexes = new Map<number, PageIndex>();
  private runId = 0;

  constructor(private readonly doc: SearchDocument) {}

  /** Stops a search in progress. */
  cancel(): void {
    this.runId += 1;
  }

  /**
   * Calls `onProgress` with all matches found so far after every few pages.
   * Resolves with the full list, or null if another search started first.
   */
  async run(
    query: string,
    caseSensitive: boolean,
    onProgress: (matches: readonly FindMatch[], scanned: number) => void,
  ): Promise<readonly FindMatch[] | null> {
    const id = ++this.runId;
    const matches: FindMatch[] = [];
    if (query.trim() === '') {
      onProgress(matches, this.doc.numPages);
      return matches;
    }
    for (let first = 0; first < this.doc.numPages; first += PAGES_PER_TURN) {
      const last = Math.min(this.doc.numPages, first + PAGES_PER_TURN);
      const turn: Promise<PageIndex>[] = [];
      for (let page = first; page < last; page += 1) turn.push(this.indexOf(page));
      const indexes = await Promise.all(turn);
      if (id !== this.runId) return null;
      indexes.forEach((index, i) => {
        matches.push(...findInPage(first + i, index, query, caseSensitive));
      });
      onProgress(matches, last);
      // Let input and drawing run between turns on a large document.
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      if (id !== this.runId) return null;
    }
    return matches;
  }

  private async indexOf(page: number): Promise<PageIndex> {
    const cached = this.indexes.get(page);
    if (cached) return cached;
    const content = await (await this.doc.getPage(page + 1)).getTextContent();
    const runs: string[] = [];
    const endsLine: boolean[] = [];
    for (const item of content.items as readonly { str?: string; hasEOL?: boolean }[]) {
      if (item.str === undefined) continue;
      runs.push(item.str);
      endsLine.push(item.hasEOL === true);
    }
    const text: PageText = { runs, endsLine };
    const index = indexPage(text);
    this.indexes.set(page, index);
    return index;
  }
}
