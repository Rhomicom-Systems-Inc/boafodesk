import { defaultKeymap } from '@codemirror/commands';
import { Compartment, EditorState } from '@codemirror/state';
import { syntaxHighlighting } from '@codemirror/language';
import { highlightSelectionMatches, search, searchKeymap } from '@codemirror/search';
import { EditorView, keymap } from '@codemirror/view';
import { matchLanguage } from './languages';
import { editorTheme, highlightStyle } from './theme';

export interface ReadOnlyView {
  /** Replaces the text, and the grammar picked from `fileName` (e.g. "body.json"), or plain text for null. */
  setText(text: string, fileName: string | null): void;
  destroy(): void;
}

/**
 * A read-only CodeMirror view for other packages, such as the API client's
 * response body. It uses the code editor's theme and cannot be edited. Text
 * is always shown as text: nothing in it is parsed as HTML.
 */
export function createReadOnlyView(
  parent: HTMLElement,
  options: { text: string; fileName: string | null; ariaLabel: string },
): ReadOnlyView {
  const language = new Compartment();
  const view = new EditorView({
    parent,
    state: EditorState.create({
      doc: options.text,
      extensions: [
        EditorState.readOnly.of(true),
        EditorView.editable.of(false),
        EditorView.lineWrapping,
        language.of([]),
        syntaxHighlighting(highlightStyle),
        highlightSelectionMatches(),
        search({ top: true }),
        editorTheme,
        EditorView.contentAttributes.of({ 'aria-label': options.ariaLabel }),
        keymap.of([...defaultKeymap, ...searchKeymap]),
      ],
    }),
  });
  let generation = 0;

  const applyLanguage = async (fileName: string | null): Promise<void> => {
    generation += 1;
    const mine = generation;
    const description = matchLanguage(fileName);
    if (!description) {
      view.dispatch({ effects: language.reconfigure([]) });
      return;
    }
    try {
      const support = await description.load();
      if (mine === generation) view.dispatch({ effects: language.reconfigure(support) });
    } catch {
      // The grammar did not load: the text stays plain, which is still readable.
    }
  };
  void applyLanguage(options.fileName);

  return {
    setText(text, fileName) {
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } });
      void applyLanguage(fileName);
    },
    destroy() {
      generation += 1;
      view.destroy();
    },
  };
}
