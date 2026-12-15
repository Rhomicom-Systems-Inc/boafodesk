import { format, type Edit } from 'jsonc-parser';

/**
 * The edits that lay out a JSON document with `tabSize` spaces per level.
 * They only add, remove or replace white space, so every token and every
 * comment stays as it is.
 */
export function formatJsonEdits(text: string, tabSize: number): Edit[] {
  return format(text, undefined, { insertSpaces: true, tabSize, eol: '\n' });
}
