import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { syntaxHighlighting } from '@codemirror/language';
import { languages } from '@codemirror/language-data';
import { Compartment, EditorState, type Extension, RangeSetBuilder } from '@codemirror/state';
import {
  Decoration,
  type DecorationSet,
  EditorView,
  keymap,
  ViewPlugin,
  type ViewUpdate,
} from '@codemirror/view';
import { classHighlighter } from '@lezer/highlight';
import type { LiveFeatures } from '../live/features';

export interface SourceEditorOptions {
  /** Called right after each change the user makes. Not called for setText. */
  onChange?: () => void;
  /** Called when the selection or the text changes. */
  onSelectionChange?: () => void;
  /** Image paste and drop, and the label of the text area. */
  features?: Pick<LiveFeatures, 'handleImageFiles' | 't'>;
  focusMode?: boolean;
}

export interface SourceEditor {
  getText(): string;
  /** Replaces the text. Does not count as a user change. */
  setText(text: string): void;
  /** The cursor, 1-based line and column. */
  getCursor(): { line: number; column: number };
  /** The selected text, or '' when the selection is empty. */
  getSelectedText(): string;
  /** Moves the cursor to a 1-based line and column and scrolls it into view. */
  reveal(line: number, column?: number): void;
  setFocusMode(on: boolean): void;
  focus(): void;
  /** The element that scrolls. */
  readonly scroller: HTMLElement;
  readonly view: EditorView;
  destroy(): void;
}

const currentLine = Decoration.line({ class: 'kd-focus-current' });

/** Marks the lines of the paragraph the cursor is in, so focus mode can dim the rest. */
const focusLines = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = this.build(view);
    }
    update(update: ViewUpdate): void {
      if (update.docChanged || update.selectionSet) this.decorations = this.build(update.view);
    }
    build(view: EditorView): DecorationSet {
      const { doc } = view.state;
      const head = doc.lineAt(view.state.selection.main.head).number;
      const blank = (n: number) => doc.line(n).text.trim() === '';
      let first = head;
      let last = head;
      if (!blank(head)) {
        while (first > 1 && !blank(first - 1)) first--;
        while (last < doc.lines && !blank(last + 1)) last++;
      }
      const builder = new RangeSetBuilder<Decoration>();
      for (let n = first; n <= last; n++)
        builder.add(doc.line(n).from, doc.line(n).from, currentLine);
      return builder.finish();
    }
  },
  { decorations: (plugin) => plugin.decorations },
);

function imageFiles(list: FileList | null | undefined): File[] {
  return Array.from(list ?? []).filter((file) => file.type.startsWith('image/'));
}

function imageMarkdown(images: ReadonlyArray<{ src: string; alt: string }>): string {
  return images.map((image) => `![${image.alt}](${image.src})`).join('\n');
}

function imageHandlers(features: SourceEditorOptions['features']): Extension {
  const insertAt =
    (view: EditorView, pos: number | null) =>
    (images: ReadonlyArray<{ src: string; alt: string }>) => {
      if (images.length === 0) return;
      const text = imageMarkdown(images);
      const from = pos ?? view.state.selection.main.from;
      const to = pos ?? view.state.selection.main.to;
      view.dispatch({
        changes: { from, to, insert: text },
        selection: { anchor: from + text.length },
        scrollIntoView: true,
      });
    };
  return EditorView.domEventHandlers({
    paste: (event, view) => {
      const files = imageFiles(event.clipboardData?.files);
      if (files.length === 0 || !features?.handleImageFiles) return false;
      const handled = features.handleImageFiles(files, 'paste', insertAt(view, null));
      if (handled) event.preventDefault();
      return handled;
    },
    drop: (event, view) => {
      const files = imageFiles(event.dataTransfer?.files);
      if (files.length === 0 || !features?.handleImageFiles) return false;
      const pos = view.posAtCoords({ x: event.clientX, y: event.clientY });
      const handled = features.handleImageFiles(files, 'drop', insertAt(view, pos));
      if (handled) event.preventDefault();
      return handled;
    },
  });
}

/** The Markdown source editor: plain text with Markdown coloring. */
export function createSourceEditor(
  host: HTMLElement,
  text: string,
  options: SourceEditorOptions = {},
): SourceEditor {
  let silent = false;
  const focus = new Compartment();
  const view = new EditorView({
    parent: host,
    state: EditorState.create({
      doc: text,
      extensions: [
        history(),
        keymap.of([...defaultKeymap, ...historyKeymap, indentWithTab]),
        markdown({ base: markdownLanguage, codeLanguages: languages }),
        syntaxHighlighting(classHighlighter),
        EditorView.lineWrapping,
        EditorView.contentAttributes.of({
          'aria-label': options.features?.t('sourceLabel') ?? 'Markdown source',
          'aria-multiline': 'true',
          spellcheck: 'true',
        }),
        focus.of(options.focusMode ? focusLines : []),
        imageHandlers(options.features),
        EditorView.updateListener.of((update) => {
          if (update.docChanged && !silent) options.onChange?.();
          if (update.docChanged || update.selectionSet) options.onSelectionChange?.();
        }),
      ],
    }),
  });

  return {
    getText: () => view.state.doc.toString(),
    setText: (next) => {
      silent = true;
      try {
        view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: next } });
      } finally {
        silent = false;
      }
    },
    getCursor: () => {
      const head = view.state.selection.main.head;
      const line = view.state.doc.lineAt(head);
      return { line: line.number, column: head - line.from + 1 };
    },
    getSelectedText: () => {
      const { from, to } = view.state.selection.main;
      return view.state.sliceDoc(from, to);
    },
    reveal: (line, column = 1) => {
      const { doc } = view.state;
      const target = doc.line(Math.min(Math.max(1, line), doc.lines));
      const pos = Math.min(target.from + Math.max(0, column - 1), target.to);
      view.dispatch({
        selection: { anchor: pos },
        effects: EditorView.scrollIntoView(pos, { y: 'center' }),
      });
    },
    setFocusMode: (on) => view.dispatch({ effects: focus.reconfigure(on ? focusLines : []) }),
    focus: () => view.focus(),
    scroller: view.scrollDOM,
    view,
    destroy: () => view.destroy(),
  };
}
