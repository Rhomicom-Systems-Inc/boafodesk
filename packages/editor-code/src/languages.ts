import { LanguageDescription } from '@codemirror/language';
import { languages } from '@codemirror/language-data';
import { baseName } from './state';

/**
 * The language for a file name, or null for plain text. The grammar is not
 * loaded here: call `load()` on the result so it only costs when needed.
 */
export function matchLanguage(path: string | null): LanguageDescription | null {
  if (path === null) return null;
  return LanguageDescription.matchFilename(languages, baseName(path));
}
