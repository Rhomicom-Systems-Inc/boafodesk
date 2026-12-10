import { keymap } from '@milkdown/kit/prose/keymap';
import type { Node } from '@milkdown/kit/prose/model';
import { Selection, TextSelection, type EditorState, type Plugin } from '@milkdown/kit/prose/state';
import type { EditorView } from '@milkdown/kit/prose/view';

/** Blocks the cursor cannot leave downward by typing, because Enter stays inside them. */
const TRAPPING = new Set(['code_block', 'math_block', 'table', 'html']);

/** True when the last top-level block is one the user cannot type below. */
export function endsInTrappingBlock(doc: Node): boolean {
  const last = doc.lastChild;
  return last !== null && TRAPPING.has(last.type.name);
}

/** Adds an empty paragraph at the end of the document and puts the cursor in it. */
function appendParagraph(state: EditorState, dispatch: EditorView['dispatch']): boolean {
  const paragraph = state.schema.nodes['paragraph']?.createAndFill();
  if (!paragraph) return false;
  const end = state.doc.content.size;
  const tr = state.tr.insert(end, paragraph);
  tr.setSelection(TextSelection.create(tr.doc, end + 1)).scrollIntoView();
  dispatch(tr);
  return true;
}

/** True when the cursor is on the last line of the document's last block. */
function atBottomOfLastBlock(view: EditorView): boolean {
  const { selection, doc } = view.state;
  if (!selection.empty) return false;
  const { $head } = selection;
  if ($head.depth === 0 || $head.index(0) !== doc.childCount - 1) return false;
  const top = doc.lastChild;
  if (!top || !TRAPPING.has(top.type.name)) return false;
  // In a table, only the last row leads out of it.
  if (top.type.name === 'table' && $head.depth >= 2 && $head.index(1) !== top.childCount - 1) {
    return false;
  }
  return view.endOfTextblock('down');
}

/**
 * ArrowDown on the last line of a code block, math block or table that
 * ends the document adds a paragraph below it, so there is somewhere to type.
 */
export function exitBlockPlugin(): Plugin {
  return keymap({
    ArrowDown: (state, dispatch, view) => {
      if (!view || !dispatch || !atBottomOfLastBlock(view)) return false;
      return appendParagraph(state, dispatch);
    },
  });
}

/**
 * Focuses the editor with the cursor at the end. When the document ends in a
 * block the user cannot type below, an empty paragraph is added first.
 */
export function focusEnd(view: EditorView): void {
  if (endsInTrappingBlock(view.state.doc)) {
    appendParagraph(view.state, view.dispatch.bind(view));
  } else {
    view.dispatch(view.state.tr.setSelection(Selection.atEnd(view.state.doc)));
  }
  view.focus();
}
