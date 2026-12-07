/** A top-level block of a Markdown text: its type and where its text is. */
export interface BlockSpan {
  type: string;
  start: number;
  end: number;
}

/** Splits a Markdown text into its top-level blocks. */
export type BlockSplitter = (markdown: string) => BlockSpan[];

const BLANK = /^[ \t\r\n]*$/;
/** Two or more blank lines in a row somewhere in the text. */
const BLANK_RUN = /\n[ \t]*\r?\n[ \t]*\r?\n/;

function newlines(text: string): number {
  let count = 0;
  for (const char of text) if (char === '\n') count++;
  return count;
}

/**
 * Puts back the runs of blank lines between top-level blocks that the
 * serializer collapsed next to an edited block.
 *
 * The editor keeps the text of untouched blocks and of the space between
 * two untouched neighbors. Next to an edited block it writes one blank
 * line. Here every gap of the output that touches an edited block (a
 * block whose text is not in the source) gets the gap the kept neighbor
 * had on that side in the source, when that gap was only blank lines
 * and longer. The fix is dropped if the result splits into other blocks.
 */
export function restoreBlankLines(source: string, output: string, split: BlockSplitter): string {
  if (output === source || !BLANK_RUN.test(source)) return output;
  const before = split(source);
  const after = split(output);
  if (after.length < 2) return output;

  // Each output block's position in the source, matching texts in order.
  const matched: Array<number | null> = [];
  let next = 0;
  for (const block of after) {
    const text = output.slice(block.start, block.end);
    let found: number | null = null;
    for (let at = next; at < before.length; at++) {
      const candidate = before[at];
      if (candidate && source.slice(candidate.start, candidate.end) === text) {
        found = at;
        break;
      }
    }
    matched.push(found);
    if (found !== null) next = found + 1;
  }

  let result = '';
  let cursor = 0;
  let changed = false;
  for (let index = 0; index + 1 < after.length; index++) {
    const left = after[index];
    const right = after[index + 1];
    if (!left || !right) continue;
    const gap = output.slice(left.end, right.start);
    if (!BLANK.test(gap) || newlines(gap) < 2) continue;
    const leftSource = matched[index] ?? null;
    const rightSource = matched[index + 1] ?? null;
    let wanted: string | null = null;
    if (leftSource !== null && rightSource === null) {
      const following = before[leftSource + 1];
      const kept = before[leftSource];
      if (kept && following) wanted = source.slice(kept.end, following.start);
    } else if (leftSource === null && rightSource !== null && rightSource > 0) {
      const preceding = before[rightSource - 1];
      const kept = before[rightSource];
      if (kept && preceding) wanted = source.slice(preceding.end, kept.start);
    }
    if (wanted === null || !BLANK.test(wanted) || newlines(wanted) <= newlines(gap)) continue;
    result += output.slice(cursor, left.end) + wanted;
    cursor = right.start;
    changed = true;
  }
  if (!changed) return output;
  result += output.slice(cursor);

  const check = split(result);
  const same =
    check.length === after.length && check.every((block, at) => block.type === after[at]?.type);
  return same ? result : output;
}
