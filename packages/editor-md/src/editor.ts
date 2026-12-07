import {
  defaultValueCtx,
  Editor,
  editorViewCtx,
  preserveSourceCtx,
  rootCtx,
} from '@milkdown/kit/core';
import { history } from '@milkdown/kit/plugin/history';
import { listener, listenerCtx } from '@milkdown/kit/plugin/listener';
import { commonmark } from '@milkdown/kit/preset/commonmark';
import { gfm } from '@milkdown/kit/preset/gfm';
import type { EditorView } from '@milkdown/kit/prose/view';
import { getMarkdown, replaceAll } from '@milkdown/kit/utils';
import { keepCodeBlockMeta } from './code-block-meta';
import { math } from './math';

export interface MarkdownEditorOptions {
  /**
   * Keep the Markdown text of blocks that were not edited, byte for byte.
   * Defaults to true. Turn it off to see what the serializer alone writes.
   */
  preserveSource?: boolean;
  /** Called after the document changes, at most once per 200 ms pause (the listener's debounce). */
  onChange?: () => void;
}

export interface MarkdownEditor {
  getMarkdown(): string;
  setMarkdown(markdown: string): void;
  destroy(): Promise<void>;
  /** The Milkdown editor, for tests and measurements. */
  readonly editor: Editor;
  /** The ProseMirror view, for tests and measurements. */
  readonly view: EditorView;
}

/** Creates a Milkdown editor inside `host`, loaded with `markdown`. */
export async function createMarkdownEditor(
  host: HTMLElement,
  markdown: string,
  options: MarkdownEditorOptions = {},
): Promise<MarkdownEditor> {
  const { preserveSource = true, onChange } = options;
  const editor = Editor.make()
    .config((ctx) => {
      ctx.set(rootCtx, host);
      ctx.set(defaultValueCtx, markdown);
      ctx.set(preserveSourceCtx, preserveSource);
      keepCodeBlockMeta(ctx);
      if (onChange) {
        ctx.get(listenerCtx).updated((_ctx, doc, prevDoc) => {
          if (!doc.eq(prevDoc)) onChange();
        });
      }
    })
    .use(commonmark)
    .use(gfm)
    .use(math)
    .use(history)
    .use(listener);

  await editor.create();

  return {
    getMarkdown: () => editor.action(getMarkdown()),
    setMarkdown: (next) => editor.action(replaceAll(next)),
    destroy: async () => {
      await editor.destroy();
    },
    editor,
    get view() {
      return editor.action((ctx) => ctx.get(editorViewCtx));
    },
  };
}
