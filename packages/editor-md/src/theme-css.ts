/**
 * User themes are plain CSS from files the user put in the themes folder.
 * Before one is injected it is cleaned so that it cannot load anything
 * from outside the app or restyle the workbench:
 *
 * - `@import` rules are removed.
 * - `url()`, `image()`, `image-set()` and `src()` values become `none`,
 *   except `url()` with a `data:` URL.
 * - Backslash escapes outside strings are removed, so `u\72l(` cannot
 *   spell `url(` past the check above.
 * - Braces are balanced, so the text cannot close the `@scope` block it
 *   is wrapped in. Unclosed comments and strings are closed.
 */

const LOADING_FUNCTIONS = new Set(['url', 'image', 'image-set', '-webkit-image-set', 'src']);

interface Cursor {
  css: string;
  at: number;
}

function readString(cursor: Cursor): string {
  const quote = cursor.css[cursor.at] ?? '"';
  let out = quote;
  cursor.at++;
  while (cursor.at < cursor.css.length) {
    const char = cursor.css[cursor.at] ?? '';
    if (char === '\\') {
      out += cursor.css.slice(cursor.at, cursor.at + 2);
      cursor.at += 2;
      continue;
    }
    cursor.at++;
    if (char === quote) return out + char;
    if (char === '\n') return out + quote + char;
    out += char;
  }
  return out + quote;
}

function skipComment(cursor: Cursor): void {
  const end = cursor.css.indexOf('*/', cursor.at + 2);
  cursor.at = end < 0 ? cursor.css.length : end + 2;
}

/** Reads a function's arguments up to its matching `)`. Returns them without the parentheses. */
function readArguments(cursor: Cursor): string {
  let depth = 1;
  let out = '';
  cursor.at++;
  while (cursor.at < cursor.css.length) {
    const char = cursor.css[cursor.at] ?? '';
    if (char === '"' || char === "'") {
      out += readString(cursor);
      continue;
    }
    if (char === '(') depth++;
    if (char === ')') {
      depth--;
      if (depth === 0) {
        cursor.at++;
        return out;
      }
    }
    out += char;
    cursor.at++;
  }
  return out;
}

function isDataUrl(args: string): boolean {
  return /^\s*["']?data:/i.test(args);
}

/** Skips an at-rule up to and with its `;`, or its block. */
function skipAtRule(cursor: Cursor): void {
  while (cursor.at < cursor.css.length) {
    const char = cursor.css[cursor.at] ?? '';
    if (char === '"' || char === "'") {
      readString(cursor);
      continue;
    }
    cursor.at++;
    if (char === ';') return;
  }
}

export function sanitizeThemeCss(css: string): string {
  const cursor: Cursor = { css, at: 0 };
  let out = '';
  let depth = 0;
  while (cursor.at < css.length) {
    const char = css[cursor.at] ?? '';
    if (char === '/' && css[cursor.at + 1] === '*') {
      skipComment(cursor);
      out += ' ';
      continue;
    }
    if (char === '"' || char === "'") {
      out += readString(cursor);
      continue;
    }
    if (char === '\\') {
      cursor.at += 2;
      continue;
    }
    if (char === '{') {
      depth++;
    } else if (char === '}') {
      if (depth === 0) {
        cursor.at++;
        continue;
      }
      depth--;
    } else if (char === '@' && /^@import\b/i.test(css.slice(cursor.at, cursor.at + 8))) {
      skipAtRule(cursor);
      continue;
    } else if (/[a-zA-Z-]/.test(char) && !/[\w-]/.test(css[cursor.at - 1] ?? '')) {
      const name = /^[a-zA-Z-][\w-]*/.exec(css.slice(cursor.at))?.[0] ?? char;
      if (css[cursor.at + name.length] === '(' && LOADING_FUNCTIONS.has(name.toLowerCase())) {
        cursor.at += name.length;
        const args = readArguments(cursor);
        out += name.toLowerCase() === 'url' && isDataUrl(args) ? `url(${args})` : 'none';
        continue;
      }
      out += name;
      cursor.at += name.length;
      continue;
    }
    out += char;
    cursor.at++;
  }
  return out + '}'.repeat(depth);
}

/** The cleaned CSS, limited to the rendered Markdown inside `.kd-markdown`. */
export function scopeThemeCss(css: string, scope = '.kd-markdown'): string {
  return `@scope (${scope}) to (.kd-md-bar, .kd-md-error) {\n${sanitizeThemeCss(css)}\n}\n`;
}
