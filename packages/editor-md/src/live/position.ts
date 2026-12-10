import { Selection } from '@milkdown/kit/prose/state';
import type { EditorView } from '@milkdown/kit/prose/view';
import type { BlockSpan } from '../blank-lines';

/*
 * The live editor has no line numbers. These map between its positions
 * and lines of the Markdown text through the top-level blocks: the n-th
 * top-level node is the n-th top-level block of the text (definitions
 * have no node). Inside a block the mapping is approximate.
 */

const FENCED = new Set(['code_block', 'math_block']);

function lineAt(text: string, offset: number): number {
  let line = 1;
  for (let i = 0; i < offset && i < text.length; i++) if (text.charCodeAt(i) === 10) line++;
  return line;
}

function visibleBlocks(blocks: readonly BlockSpan[]): BlockSpan[] {
  return blocks.filter((block) => block.type !== 'definition');
}

/** The 1-based line and column in `markdown` closest to the live editor's cursor. */
export function liveCursorLine(
  view: EditorView,
  markdown: string,
  blocks: readonly BlockSpan[],
): { line: number; column: number } {
  const visible = visibleBlocks(blocks);
  const { $head } = view.state.selection;
  if (visible.length === 0) return { line: 1, column: 1 };
  const index = Math.min($head.index(0), visible.length - 1);
  const block = visible[index]!;
  const startLine = lineAt(markdown, block.start);
  if ($head.depth === 0) return { line: startLine, column: 1 };
  const top = $head.before(1);
  const node = view.state.doc.nodeAt(top);
  const before = view.state.doc.textBetween(top + 1, $head.pos, '\n', ' ');
  const lines = before.split('\n');
  const fence = node && FENCED.has(node.type.name) ? 1 : 0;
  const line = Math.min(startLine + fence + lines.length - 1, lineAt(markdown, block.end));
  return { line, column: (lines[lines.length - 1]?.length ?? 0) + 1 };
}

/** Puts the live editor's cursor at the start of the block that holds `line` and scrolls to it. */
export function revealLiveLine(
  view: EditorView,
  markdown: string,
  blocks: readonly BlockSpan[],
  line: number,
): void {
  const visible = visibleBlocks(blocks);
  let index = 0;
  visible.forEach((block, i) => {
    if (lineAt(markdown, block.start) <= line) index = i;
  });
  const { doc } = view.state;
  index = Math.min(index, doc.childCount - 1);
  if (index < 0) return;
  let pos = 0;
  for (let i = 0; i < index; i++) pos += doc.child(i).nodeSize;
  const target = Math.min(pos + 1, doc.content.size);
  const selection = Selection.near(doc.resolve(target));
  view.dispatch(view.state.tr.setSelection(selection).scrollIntoView());
}

/** Gives the live editor focus with the cursor at the end of the document. */
export function focusLiveEnd(view: EditorView): void {
  view.dispatch(view.state.tr.setSelection(Selection.atEnd(view.state.doc)));
  view.focus();
}
