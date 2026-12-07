/**
 * A small glob matcher for the include and exclude boxes of find in files.
 * Supports `**`, `*`, `?` and `{a,b}` (nestable). Patterns are relative to a
 * project folder. A pattern without a slash matches at any depth, and a
 * pattern that matches a folder also matches everything inside it.
 */

const REGEX_SPECIAL = /[\\^$.*+?()[\]{}|/-]/g;

function escapeChar(char: string): string {
  return char.replace(REGEX_SPECIAL, '\\$&');
}

/** Index of the `}` closing the `{` at `open`, or -1 if it never closes. */
function findClosingBrace(pattern: string, open: number): number {
  let depth = 0;
  for (let i = open; i < pattern.length; i++) {
    const char = pattern[i];
    if (char === '{') depth++;
    else if (char === '}') {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function splitAlternatives(body: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < body.length; i++) {
    const char = body[i];
    if (char === '{') depth++;
    else if (char === '}') depth--;
    else if (char === ',' && depth === 0) {
      parts.push(body.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(body.slice(start));
  return parts;
}

function convert(pattern: string): string {
  let out = '';
  let i = 0;
  while (i < pattern.length) {
    const char = pattern[i] as string;
    if (char === '*') {
      if (pattern[i + 1] === '*') {
        if (pattern[i + 2] === '/') {
          out += '(?:.*/)?';
          i += 3;
        } else {
          out += '.*';
          i += 2;
        }
      } else {
        out += '[^/]*';
        i += 1;
      }
    } else if (char === '?') {
      out += '[^/]';
      i += 1;
    } else if (char === '{') {
      const close = findClosingBrace(pattern, i);
      if (close === -1) {
        out += escapeChar(char);
        i += 1;
      } else {
        const alternatives = splitAlternatives(pattern.slice(i + 1, close));
        out += `(?:${alternatives.map(convert).join('|')})`;
        i = close + 1;
      }
    } else {
      out += escapeChar(char);
      i += 1;
    }
  }
  return out;
}

/** Compiles one glob into a regular expression over relative paths with forward slashes. */
export function globToRegExp(glob: string): RegExp {
  let pattern = glob.trim().replace(/\\/g, '/');
  pattern = pattern.replace(/^\.\//, '').replace(/\/+$/, '');
  const anchored = pattern.startsWith('/');
  if (anchored) pattern = pattern.replace(/^\/+/, '');
  const anywhere = !anchored && !pattern.includes('/');
  const prefix = anywhere ? '(?:.*/)?' : '';
  return new RegExp(`^${prefix}(?:${convert(pattern)})(?:/.*)?$`);
}

export type PathMatcher = (relativePath: string) => boolean;

/** Compiles a list of globs. Blank entries are ignored. The matcher is true if any glob matches. */
export function compileGlobs(globs: readonly string[]): PathMatcher | null {
  const regexes = globs.filter((glob) => glob.trim() !== '').map((glob) => globToRegExp(glob));
  if (regexes.length === 0) return null;
  return (relativePath) => regexes.some((regex) => regex.test(relativePath));
}

/** Splits the comma-separated text of an include or exclude box, keeping commas inside braces. */
export function splitGlobList(text: string): string[] {
  return splitAlternatives(text)
    .map((part) => part.trim())
    .filter((part) => part !== '');
}
