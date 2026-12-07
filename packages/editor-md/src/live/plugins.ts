import type { Node } from '@milkdown/kit/prose/model';
import { Plugin, PluginKey, type EditorState } from '@milkdown/kit/prose/state';
import { Decoration, DecorationSet } from '@milkdown/kit/prose/view';
import { highlightCode, onLanguageLoaded, type TokenRange } from './highlight';

/** Blocks whose source shows only while the cursor is in them. */
const SOURCE_BLOCKS = new Set(['math_block', 'code_block']);

/**
 * Marks the block the cursor is in: `kd-active` on the innermost math or
 * code block (its node view then shows the source) and `kd-focus-current`
 * on the top-level block (focus mode keeps that one bright).
 */
export function activeBlockPlugin(): Plugin {
  const build = (state: EditorState): DecorationSet => {
    const { $head } = state.selection;
    const decorations: Decoration[] = [];
    if ($head.depth >= 1) {
      const top = $head.before(1);
      const topNode = state.doc.nodeAt(top);
      if (topNode) {
        decorations.push(
          Decoration.node(top, top + topNode.nodeSize, { class: 'kd-focus-current' }),
        );
      }
    } else {
      const after = state.doc.nodeAt($head.pos);
      if (after) {
        decorations.push(
          Decoration.node($head.pos, $head.pos + after.nodeSize, { class: 'kd-focus-current' }),
        );
      }
    }
    for (let depth = $head.depth; depth >= 1; depth--) {
      const node = $head.node(depth);
      if (SOURCE_BLOCKS.has(node.type.name)) {
        const from = $head.before(depth);
        decorations.push(Decoration.node(from, from + node.nodeSize, { class: 'kd-active' }));
        break;
      }
    }
    return DecorationSet.create(state.doc, decorations);
  };
  const key = new PluginKey<DecorationSet>('kd-active-block');
  return new Plugin({
    key,
    state: {
      init: (_config, state) => build(state),
      apply: (tr, value, _old, state) => (tr.docChanged || tr.selectionSet ? build(state) : value),
    },
    props: { decorations: (state) => key.getState(state) },
  });
}

const tokenCache = new WeakMap<Node, TokenRange[]>();
const REFRESH = 'kd-highlight-refresh';

function highlightDecorations(doc: Node): DecorationSet {
  const decorations: Decoration[] = [];
  doc.descendants((node, pos) => {
    if (node.type.name !== 'code_block') return !node.isTextblock;
    let ranges = tokenCache.get(node);
    if (!ranges) {
      const fresh = highlightCode(node.textContent, String(node.attrs['language'] ?? ''));
      if (!fresh) return false;
      tokenCache.set(node, fresh);
      ranges = fresh;
    }
    for (const range of ranges) {
      decorations.push(
        Decoration.inline(pos + 1 + range.from, pos + 1 + range.to, { class: range.classes }),
      );
    }
    return false;
  });
  return DecorationSet.create(doc, decorations);
}

/** Colors the code in fenced code blocks by language. */
export function codeHighlightPlugin(): Plugin {
  const key = new PluginKey<DecorationSet>('kd-code-highlight');
  return new Plugin({
    key,
    state: {
      init: (_config, state) => highlightDecorations(state.doc),
      apply: (tr, value, _old, state) =>
        tr.docChanged || tr.getMeta(REFRESH) ? highlightDecorations(state.doc) : value,
    },
    props: { decorations: (state) => key.getState(state) },
    view: (view) => {
      const off = onLanguageLoaded(() => {
        if (!view.isDestroyed) view.dispatch(view.state.tr.setMeta(REFRESH, true));
      });
      return { destroy: off };
    },
  });
}

export interface ChangeCallbacks {
  /** The user changed the document. Not called for loads or plugin fix-ups. */
  onChange(): void;
  /** The selection or the document changed. */
  onSelectionChange?(): void;
  /** True while the host replaces the text itself; changes then are not the user's. */
  isSilent(): boolean;
}

/** Reports edits as they happen, without the listener plugin's debounce. */
export function changePlugin(callbacks: ChangeCallbacks): Plugin {
  const key = new PluginKey<number>('kd-change');
  return new Plugin<number>({
    key,
    state: {
      init: () => 0,
      apply: (tr, value) =>
        tr.docChanged && tr.getMeta('addToHistory') !== false ? value + 1 : value,
    },
    view: () => ({
      update: (view, previous) => {
        if (key.getState(view.state) !== key.getState(previous) && !callbacks.isSilent()) {
          callbacks.onChange();
        }
        if (view.state.doc !== previous.doc || !view.state.selection.eq(previous.selection)) {
          callbacks.onSelectionChange?.();
        }
      },
    }),
  });
}
