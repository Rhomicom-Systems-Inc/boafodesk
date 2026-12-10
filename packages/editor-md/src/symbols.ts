import type { DocumentSymbol } from '@boafodesk/contracts';

const ATX = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?(?:[ \t]+#+)?[ \t]*$/;
const SETEXT = /^ {0,3}(=+|-+)[ \t]*$/;
const FENCE = /^ {0,3}(`{3,}|~{3,})/;
const MATH_FENCE = /^ {0,3}(\${2,})[ \t]*$/;
/** Lines that start a block of their own, so they cannot be the text of a setext heading. */
const NOT_PARAGRAPH = /^ {0,3}(?:[>#|]|[-*+][ \t]|\d{1,9}[.)][ \t]|<|(?:[-*_][ \t]*){3,}$)/;

/** The heading's text without the most common inline syntax. */
export function headingName(raw: string): string {
  return raw
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/!?\[([^\]]*)\]\[[^\]]*\]/g, '$1')
    .replace(/`+/g, '')
    .replace(/(\*\*|__)(.+?)\1/g, '$2')
    .replace(/(?<!\\)\*(.+?)(?<!\\)\*/g, '$1')
    .replace(/(^|\W)_(.+?)_(?!\w)/g, '$1$2')
    .replace(/\\([!-/:-@[-`{-~])/g, '$1')
    .replace(/[ \t]+/g, ' ')
    .trim();
}

/**
 * The headings of a Markdown text with their 1-based source lines. Reads
 * the text line by line: fenced code, math blocks and front matter are
 * skipped, ATX and setext headings are found. Headings inside block
 * quotes and lists are not part of the outline.
 */
export function extractHeadings(markdown: string): DocumentSymbol[] {
  const lines = markdown.split(/\r?\n/);
  const symbols: DocumentSymbol[] = [];
  let fence: { char: string; size: number } | null = null;
  let math: number | null = null;
  let paragraph: { start: number; text: string[] } | null = null;
  let index = 0;

  if (lines[0] === '---') {
    const end = lines.findIndex((line, at) => at > 0 && (line === '---' || line === '...'));
    if (end > 0) index = end + 1;
  }

  for (; index < lines.length; index++) {
    const line = lines[index] ?? '';
    if (fence) {
      const close = FENCE.exec(line);
      const marker = close?.[1];
      if (
        marker &&
        marker[0] === fence.char &&
        marker.length >= fence.size &&
        /^\s*$/.test(line.slice(line.indexOf(marker) + marker.length))
      ) {
        fence = null;
      }
      continue;
    }
    if (math !== null) {
      const close = MATH_FENCE.exec(line);
      if (close?.[1] && close[1].length >= math) math = null;
      continue;
    }
    if (/^\s*$/.test(line)) {
      paragraph = null;
      continue;
    }
    if (paragraph) {
      const setext = SETEXT.exec(line);
      if (setext?.[1]) {
        symbols.push({
          name: headingName(paragraph.text.join(' ')),
          level: setext[1][0] === '=' ? 1 : 2,
          kind: 'heading',
          location: { line: paragraph.start + 1, column: 1 },
        });
        paragraph = null;
        continue;
      }
    }
    const open = FENCE.exec(line);
    if (open?.[1]) {
      const marker = open[1];
      // A backtick fence cannot have a backtick in its info string.
      if (marker[0] === '~' || !line.slice(line.indexOf(marker) + marker.length).includes('`')) {
        fence = { char: marker[0] ?? '`', size: marker.length };
        paragraph = null;
        continue;
      }
    }
    const mathOpen = MATH_FENCE.exec(line);
    if (mathOpen?.[1]) {
      math = mathOpen[1].length;
      paragraph = null;
      continue;
    }
    const atx = ATX.exec(line);
    if (atx?.[1]) {
      symbols.push({
        name: headingName(atx[2] ?? ''),
        level: atx[1].length,
        kind: 'heading',
        location: { line: index + 1, column: 1 },
      });
      paragraph = null;
      continue;
    }
    if (paragraph) {
      paragraph.text.push(line.trim());
    } else if (!NOT_PARAGRAPH.test(line) && !/^(?: {4}|\t)/.test(line)) {
      paragraph = { start: index, text: [line.trim()] };
    } else {
      paragraph = null;
    }
  }
  return symbols;
}
