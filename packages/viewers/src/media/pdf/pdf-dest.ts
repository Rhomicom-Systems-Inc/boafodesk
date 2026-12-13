import type { DocumentSymbol, PageLocation } from '@boafodesk/contracts';

/** The part of a pdf.js document that destinations and the outline need. */
export interface DestinationSource {
  getDestination(id: string): Promise<unknown[] | null>;
  getPageIndex(ref: unknown): Promise<number>;
  getPage(pageNumber: number): Promise<{ readonly view: readonly number[] }>;
  getOutline(): Promise<readonly OutlineNode[] | null>;
}

export interface OutlineNode {
  readonly title: string;
  readonly dest: string | readonly unknown[] | null;
  readonly items: readonly OutlineNode[];
}

/** More entries than this are dropped, so a hostile outline cannot flood the Outline view. */
export const OUTLINE_MAX_ENTRIES = 5000;
const OUTLINE_MAX_DEPTH = 32;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/**
 * Turns a PDF destination (a name, or an array that starts with a page
 * reference) into a page and how far down the page to go. Null when it does
 * not lead to a page of this document.
 */
export async function resolveDestination(
  source: DestinationSource,
  dest: string | readonly unknown[] | null,
  pageCount: number,
): Promise<PageLocation | null> {
  let array: readonly unknown[] | null;
  if (typeof dest === 'string') array = await source.getDestination(dest);
  else array = dest;
  if (array === null || array.length === 0) return null;

  const target = array[0];
  let pageIndex: number;
  if (typeof target === 'number') pageIndex = target;
  else if (isRecord(target)) pageIndex = await source.getPageIndex(target);
  else return null;
  if (!Number.isInteger(pageIndex) || pageIndex < 0 || pageIndex >= pageCount) return null;

  const top = await topFraction(source, pageIndex, array);
  return top > 0 ? { page: pageIndex + 1, top } : { page: pageIndex + 1 };
}

/** The vertical place a destination names, as a fraction of the page height from the top. */
async function topFraction(
  source: DestinationSource,
  pageIndex: number,
  array: readonly unknown[],
): Promise<number> {
  const kind = isRecord(array[1]) ? array[1]['name'] : undefined;
  let y: unknown;
  if (kind === 'XYZ') y = array[3];
  else if (kind === 'FitH' || kind === 'FitBH') y = array[2];
  else if (kind === 'FitR') y = array[5];
  if (typeof y !== 'number' || !Number.isFinite(y)) return 0;
  const view = (await source.getPage(pageIndex + 1)).view;
  const bottom = view[1] ?? 0;
  const top = view[3] ?? 0;
  const height = top - bottom;
  if (height <= 0) return 0;
  return Math.min(1, Math.max(0, (top - y) / height));
}

/**
 * The PDF's bookmarks as a flat list for the Outline view, in document
 * order, each with its depth. Entries that lead nowhere in the document (a
 * web link, a broken destination) are left out but their children stay.
 */
export async function loadOutlineSymbols(
  source: DestinationSource,
  pageCount: number,
  untitled: string,
): Promise<DocumentSymbol[]> {
  const outline = await source.getOutline();
  if (outline === null) return [];
  const symbols: DocumentSymbol[] = [];
  const visit = async (nodes: readonly OutlineNode[], level: number): Promise<void> => {
    for (const node of nodes) {
      if (symbols.length >= OUTLINE_MAX_ENTRIES) return;
      let location: PageLocation | null;
      try {
        location = await resolveDestination(source, node.dest, pageCount);
      } catch {
        // A destination that pdf.js cannot read is skipped like one that leads nowhere.
        location = null;
      }
      if (location !== null) {
        symbols.push({
          name: node.title.trim() === '' ? untitled : node.title.trim(),
          level,
          kind: 'heading',
          location,
        });
      }
      if (level < OUTLINE_MAX_DEPTH) await visit(node.items, level + 1);
    }
  };
  await visit(outline, 1);
  return symbols;
}
