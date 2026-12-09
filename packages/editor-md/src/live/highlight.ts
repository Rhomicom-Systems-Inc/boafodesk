import { LanguageDescription } from '@codemirror/language';
import { languages } from '@codemirror/language-data';
import { classHighlighter, highlightTree, tagHighlighter, tags as t } from '@lezer/highlight';

/** Extra token classes omitted by Lezer's built-in `classHighlighter`. */
export const extraHighlighter = tagHighlighter([
  {
    tag: [t.function(t.variableName), t.function(t.propertyName)],
    class: 'tok-function',
  },
  { tag: t.tagName, class: 'tok-tagName' },
  { tag: t.angleBracket, class: 'tok-angleBracket' },
]);

export const markdownHighlighters = [classHighlighter, extraHighlighter] as const;

/** A highlighted range of a code block's text, with the classes for it. */
export interface TokenRange {
  from: number;
  to: number;
  classes: string;
}

/** Longer code is shown without colors, so typing stays fast. */
const MAX_HIGHLIGHT_LENGTH = 100_000;

const loading = new Set<LanguageDescription>();
const listeners = new Set<() => void>();

/** Called when a language finished loading, so open editors can color their code again. */
export function onLanguageLoaded(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/**
 * Highlights code in the named language with the language parsers that
 * the code editor uses. Languages load on first use; until then this
 * returns null and the listeners above run when the language is ready.
 * An unknown language returns no ranges.
 */
export function highlightCode(code: string, language: string): TokenRange[] | null {
  const name = language.trim().split(/\s/, 1)[0] ?? '';
  if (name === '' || name === 'mermaid' || code.length > MAX_HIGHLIGHT_LENGTH) return [];
  const description = LanguageDescription.matchLanguageName(languages, name, true);
  if (!description) return [];
  const support = description.support;
  if (!support) {
    if (!loading.has(description)) {
      loading.add(description);
      description.load().then(
        () => listeners.forEach((listener) => listener()),
        (error: unknown) => console.error(`Could not load the ${name} highlighter:`, error),
      );
    }
    return null;
  }
  const ranges: TokenRange[] = [];
  highlightTree(support.language.parser.parse(code), markdownHighlighters, (from, to, classes) => {
    ranges.push({ from, to, classes });
  });
  return ranges;
}
