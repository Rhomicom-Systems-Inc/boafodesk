/** The text of one page as pdf.js hands it out: a list of strings, one per text run. */
export interface PageText {
  /** The text runs, in reading order. */
  readonly runs: readonly string[];
  /** True where the run ends a line, so a match can span a line break. */
  readonly endsLine: readonly boolean[];
}

/** A page's runs joined into one string, with where each run starts in it. */
export interface PageIndex {
  readonly text: string;
  readonly starts: readonly number[];
  /** Length of each run, without the space that may follow it. */
  readonly lengths: readonly number[];
}

export interface TextPosition {
  /** Index into the page's runs. */
  readonly run: number;
  /** Character offset inside that run. */
  readonly offset: number;
}

export interface FindMatch {
  /** 0-based page. */
  readonly page: number;
  readonly start: TextPosition;
  readonly end: TextPosition;
}

/**
 * Joins runs so a phrase that wraps to the next line still matches: a run
 * that ends a line adds one space, which belongs to no run. Non-breaking
 * spaces count as spaces.
 */
export function indexPage(page: PageText): PageIndex {
  const starts: number[] = [];
  const lengths: number[] = [];
  let text = '';
  page.runs.forEach((run, i) => {
    starts.push(text.length);
    lengths.push(run.length);
    text += run.replace(/\u00a0/g, ' ');
    if (page.endsLine[i] === true) text += ' ';
  });
  return { text, starts, lengths };
}

function positionOf(index: PageIndex, charIndex: number, preferEnd: boolean): TextPosition {
  let low = 0;
  let high = index.starts.length - 1;
  while (low < high) {
    const middle = (low + high + 1) >> 1;
    if ((index.starts[middle] ?? 0) <= charIndex) low = middle;
    else high = middle - 1;
  }
  const start = index.starts[low] ?? 0;
  // A match that ends exactly where a run starts ends at the end of the run before it.
  if (preferEnd && charIndex === start && low > 0) {
    const previous = low - 1;
    return { run: previous, offset: index.lengths[previous] ?? 0 };
  }
  return { run: low, offset: Math.min(charIndex - start, index.lengths[low] ?? 0) };
}

/**
 * All matches of `query` on one page, in order and without overlap. A match
 * that ends at a line break would end in the space that belongs to no run,
 * so its end moves back to the end of its last run.
 */
export function findInPage(
  page: number,
  index: PageIndex,
  query: string,
  caseSensitive: boolean,
): FindMatch[] {
  const needle = query.replace(/\u00a0/g, ' ').trim().length === 0 ? '' : query;
  if (needle === '') return [];
  const fold = (value: string): string => (caseSensitive ? value : value.toLowerCase());
  const haystack = fold(index.text);
  const wanted = fold(needle);
  // Lower-casing can change a string's length (for example a capital I with a dot). Then offsets no longer line up.
  if (haystack.length !== index.text.length || wanted.length !== needle.length) {
    return caseSensitive ? [] : findInPage(page, index, query, true);
  }
  const matches: FindMatch[] = [];
  let from = 0;
  for (;;) {
    const at = haystack.indexOf(wanted, from);
    if (at < 0) break;
    const endChar = at + wanted.length;
    matches.push({
      page,
      start: positionOf(index, at, false),
      end: positionOf(index, endChar, true),
    });
    from = endChar;
  }
  return matches;
}
