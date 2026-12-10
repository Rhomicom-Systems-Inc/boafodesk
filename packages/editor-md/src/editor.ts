import {
  defaultValueCtx,
  documentSerializerCtx,
  Editor,
  editorViewCtx,
  preserveSourceCtx,
  remarkCtx,
  rootCtx,
} from '@milkdown/kit/core';
import type { Ctx, MilkdownPlugin } from '@milkdown/kit/ctx';
import { clipboard } from '@milkdown/kit/plugin/clipboard';
import { history } from '@milkdown/kit/plugin/history';
import {
  codeBlockSchema,
  commonmark,
  htmlSchema,
  imageSchema,
} from '@milkdown/kit/preset/commonmark';
import { gfm } from '@milkdown/kit/preset/gfm';
import type { EditorView } from '@milkdown/kit/prose/view';
import { $prose, $view, getMarkdown, replaceAll } from '@milkdown/kit/utils';
import { type BlockSpan, restoreBlankLines } from './blank-lines';
import { keepCodeBlockMeta } from './code-block-meta';
import { exitBlockPlugin } from './live/exit-block';
import type { LiveFeatures } from './live/features';
import { imageFilesPlugin } from './live/paste';
import { activeBlockPlugin, changePlugin, codeHighlightPlugin } from './live/plugins';
import { codeBlockView, htmlView, imageView, mathBlockView, mathInlineView } from './live/views';
import { math, mathBlockSchema, mathInlineSchema } from './math';
import {
  keepReferenceLinks,
  type MdNode,
  referenceLinks,
  restoreDefinitions,
} from './reference-links';

export interface MarkdownEditorOptions {
  /**
   * Keep the Markdown text of blocks that were not edited, byte for byte.
   * Defaults to true. Turn it off to see what the serializer alone writes.
   */
  preserveSource?: boolean;
  /** Called right after each change the user makes. Not called for setMarkdown. */
  onChange?: () => void;
  /** Called when the selection or the document changes. */
  onSelectionChange?: () => void;
  /**
   * Turns on the rendered parts: math, diagrams, code colors, images and
   * HTML. Without it the editor shows plain nodes, which tests use.
   */
  features?: LiveFeatures;
}

export interface MarkdownEditor {
  getMarkdown(): string;
  /** Replaces the text. Does not count as a user change. */
  setMarkdown(markdown: string): void;
  /** The top-level blocks of a Markdown text, as the editor parses it. */
  blocks(markdown: string): BlockSpan[];
  destroy(): Promise<void>;
  /** The Milkdown editor, for tests and measurements. */
  readonly editor: Editor;
  /** The ProseMirror view, for tests and measurements. */
  readonly view: EditorView;
}

interface MdPoint {
  offset?: number;
}
interface MdBlock {
  type: string;
  position?: { start: MdPoint; end: MdPoint };
}

function splitBlocks(ctx: Ctx, markdown: string): BlockSpan[] {
  const tree = ctx.get(remarkCtx).parse(markdown) as unknown as { children: MdBlock[] };
  const spans: BlockSpan[] = [];
  for (const child of tree.children) {
    const start = child.position?.start.offset;
    const end = child.position?.end.offset;
    if (start === undefined || end === undefined) continue;
    spans.push({ type: child.type, start, end });
  }
  return spans;
}

function livePlugins(features: LiveFeatures): MilkdownPlugin[] {
  return [
    $view(mathBlockSchema.node, () => (node, view, getPos) => mathBlockView(node, view, getPos)),
    $view(
      mathInlineSchema.node,
      () => (node, view, getPos) => mathInlineView(node, view, getPos, features),
    ),
    $view(
      codeBlockSchema.node,
      () => (node, view, getPos) => codeBlockView(node, view, getPos, features),
    ),
    $view(imageSchema.node, () => (node, view, getPos) => imageView(node, view, getPos, features)),
    $view(htmlSchema.node, () => (node, view, getPos) => htmlView(node, view, getPos, features)),
    $prose(() => activeBlockPlugin()),
    $prose(() => codeHighlightPlugin()),
    $prose(() => imageFilesPlugin(features)),
    $prose(() => exitBlockPlugin()),
  ];
}

/** Creates a Milkdown editor inside `host`, loaded with `markdown`. */
export async function createMarkdownEditor(
  host: HTMLElement,
  markdown: string,
  options: MarkdownEditorOptions = {},
): Promise<MarkdownEditor> {
  const { preserveSource = true, onChange, onSelectionChange, features } = options;
  let silent = false;
  const editor = Editor.make()
    .config((ctx) => {
      ctx.set(rootCtx, host);
      ctx.set(defaultValueCtx, markdown);
      ctx.set(preserveSourceCtx, preserveSource);
      keepCodeBlockMeta(ctx);
      keepReferenceLinks(ctx);
    })
    .use(commonmark)
    .use(gfm)
    .use(math)
    .use(referenceLinks)
    .use(history)
    .use(
      $prose(() =>
        changePlugin({
          onChange: () => onChange?.(),
          onSelectionChange: () => onSelectionChange?.(),
          isSilent: () => silent,
        }),
      ),
    );
  if (features) editor.use(livePlugins(features));
  // After the live plugins, so pasted image files reach imageFilesPlugin first.
  // Pasted plain text is read as Markdown.
  editor.use(clipboard);

  await editor.create();

  if (preserveSource) {
    // Runs of blank lines next to an edited block and link definitions are kept.
    editor.action((ctx) => {
      const base = ctx.get(documentSerializerCtx);
      const parse = (text: string) => ctx.get(remarkCtx).parse(text) as unknown as MdNode;
      ctx.set(documentSerializerCtx, (doc, sources) => {
        const output = base(doc, sources);
        const source = sources?.current?.source;
        if (!source || output === source) return output;
        const spaced = restoreBlankLines(source, output, (text) => splitBlocks(ctx, text));
        return restoreDefinitions(source, spaced, parse);
      });
    });
  }

  return {
    getMarkdown: () => editor.action(getMarkdown()),
    setMarkdown: (next) => {
      silent = true;
      try {
        editor.action(replaceAll(next));
      } finally {
        silent = false;
      }
    },
    blocks: (text) => editor.action((ctx) => splitBlocks(ctx, text)),
    destroy: async () => {
      await editor.destroy();
    },
    editor,
    get view() {
      return editor.action((ctx) => ctx.get(editorViewCtx));
    },
  };
}
