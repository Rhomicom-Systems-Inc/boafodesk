import type { TextMatch } from '@boafodesk/contracts';

/** The part of a text search query that decides what matches. */
export interface PatternOptions {
  readonly pattern: string;
  readonly isRegex: boolean;
  readonly caseSensitive: boolean;
  readonly wholeWord: boolean;
}

export type CompiledPattern = { readonly regex: RegExp } | { readonly error: string };

/** Longest preview sent to a renderer, in UTF-16 code units. */
export const MAX_PREVIEW_LENGTH = 500;

const WORD_CHAR = /\w/;

function escapeRegExp(text: string): string {
  return text.replace(/[\\^$.*+?()[\]{}|/-]/g, '\\$&');
}

/**
 * Builds the global regular expression for a query. Returns an error message
 * instead of throwing when the pattern is not a valid regular expression.
 * Whole word on a literal only constrains an end that is a word character, so
 * "@user" still finds "x @user". On a regex it forbids a word character right
 * before and after the match.
 */
export function compilePattern(options: PatternOptions): CompiledPattern {
  let source: string;
  if (options.isRegex) {
    source = options.pattern;
    if (options.wholeWord) source = `(?<!\\w)(?:${source})(?!\\w)`;
  } else {
    source = escapeRegExp(options.pattern);
    if (options.wholeWord) {
      const first = options.pattern.charAt(0);
      const last = options.pattern.charAt(options.pattern.length - 1);
      if (WORD_CHAR.test(first)) source = `(?<!\\w)${source}`;
      if (WORD_CHAR.test(last)) source = `${source}(?!\\w)`;
    }
  }
  try {
    return { regex: new RegExp(source, options.caseSensitive ? 'g' : 'gi') };
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
}

/** Splits text into lines the way editors count them: CRLF, LF or a lone CR. */
export const LINE_BREAK = /\r\n?|\n/;

/**
 * Cuts a long line to MAX_PREVIEW_LENGTH characters around the match.
 * `start` is the 0-based match start in `line`.
 */
export function cutPreview(
  line: string,
  start: number,
  length: number,
): { preview: string; previewOffset: number } {
  if (line.length <= MAX_PREVIEW_LENGTH) return { preview: line, previewOffset: start };
  const room = Math.max(0, MAX_PREVIEW_LENGTH - length);
  const from = Math.max(
    0,
    Math.min(start - Math.floor(room / 2), line.length - MAX_PREVIEW_LENGTH),
  );
  return {
    preview: line.slice(from, from + MAX_PREVIEW_LENGTH),
    previewOffset: start - from,
  };
}

/**
 * Finds matches line by line. Empty matches are skipped, and the scan moves
 * on so a pattern like `a*` cannot loop. Stops after `limit` matches.
 */
export function findMatches(text: string, regex: RegExp, limit: number): TextMatch[] {
  const matches: TextMatch[] = [];
  const lines = text.split(LINE_BREAK);
  for (let index = 0; index < lines.length && matches.length < limit; index++) {
    const line = lines[index] as string;
    regex.lastIndex = 0;
    let match = regex.exec(line);
    while (match !== null && matches.length < limit) {
      if (match[0].length === 0) {
        regex.lastIndex = match.index + 1;
      } else {
        const { preview, previewOffset } = cutPreview(line, match.index, match[0].length);
        matches.push({
          line: index + 1,
          column: match.index + 1,
          length: match[0].length,
          preview,
          previewOffset,
        });
      }
      if (regex.lastIndex > line.length) break;
      match = regex.exec(line);
    }
  }
  return matches;
}

/** Expands `$$`, `$&`, `` $` ``, `$'`, `$1`, `$<name>` the way String.prototype.replace does. */
export function expandReplacement(template: string, match: RegExpExecArray, line: string): string {
  if (!template.includes('$')) return template;
  const groups = match.length - 1;
  return template.replace(/\$(\$|&|`|'|\d{1,2}|<[^>]*>)/g, (whole, token: string) => {
    if (token === '$') return '$';
    if (token === '&') return match[0];
    if (token === '`') return line.slice(0, match.index);
    if (token === "'") return line.slice(match.index + match[0].length);
    if (token.startsWith('<')) {
      if (!match.groups) return whole;
      return match.groups[token.slice(1, -1)] ?? '';
    }
    const n = Number(token);
    if (token.length === 2 && n > groups) {
      const single = Number(token[0]);
      if (single >= 1 && single <= groups) return (match[single] ?? '') + token[1];
    }
    if (n >= 1 && n <= groups) return match[n] ?? '';
    return whole;
  });
}

/**
 * Replaces every non-empty match, line by line, keeping each line break and a
 * leading BOM exactly as they were. `literal` skips `$` expansion.
 */
export function replaceInText(
  text: string,
  regex: RegExp,
  replacement: string,
  literal: boolean,
): { text: string; count: number } {
  const bom = text.startsWith('﻿') ? '﻿' : '';
  const body = bom ? text.slice(1) : text;
  const parts = body.split(/(\r\n?|\n)/);
  let count = 0;
  for (let i = 0; i < parts.length; i += 2) {
    const line = parts[i] as string;
    let out = '';
    let last = 0;
    regex.lastIndex = 0;
    let match = regex.exec(line);
    while (match !== null) {
      if (match[0].length === 0) {
        regex.lastIndex = match.index + 1;
      } else {
        out += line.slice(last, match.index);
        out += literal ? replacement : expandReplacement(replacement, match, line);
        last = match.index + match[0].length;
        count++;
      }
      if (regex.lastIndex > line.length) break;
      match = regex.exec(line);
    }
    if (last > 0) parts[i] = out + line.slice(last);
  }
  return { text: bom + parts.join(''), count };
}
