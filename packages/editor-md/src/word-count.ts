export interface TextCounts {
  words: number;
  characters: number;
}

const segmenter =
  typeof Intl !== 'undefined' && 'Segmenter' in Intl
    ? new Intl.Segmenter(undefined, { granularity: 'word' })
    : null;
const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

/**
 * Counts words and characters of plain text. Words come from the
 * platform's word segmenter, so text without spaces (Chinese, Japanese)
 * counts per word, not per run. Characters are user-perceived characters
 * without line breaks.
 */
export function countText(text: string): TextCounts {
  let words = 0;
  if (segmenter) {
    for (const segment of segmenter.segment(text)) if (segment.isWordLike) words++;
  } else {
    words = text.split(/\s+/).filter((part) => /[\p{L}\p{N}]/u.test(part)).length;
  }
  const withoutBreaks = text.replace(/[\r\n]/g, '');
  const characters = [...graphemes.segment(withoutBreaks)].length;
  return { words, characters };
}

/**
 * Plain text of Markdown source, close enough for counting words: drops
 * front matter, fences, HTML tags, link targets and block markers, and
 * keeps the text a reader sees.
 */
export function markdownToPlainText(markdown: string): string {
  let text = markdown.replace(/\r\n?/g, '\n');
  text = text.replace(/^---\n[\s\S]*?\n(?:---|\.\.\.)(?:\n|$)/, '');
  return text
    .split('\n')
    .filter((line) => !/^ {0,3}(?:`{3,}|~{3,}|\${2,})/.test(line))
    .filter((line) => !/^ {0,3}\[[^\]]+\]:\s/.test(line))
    .filter((line) => !/^ {0,3}\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/.test(line))
    .map((line) =>
      line
        .replace(
          /^ {0,3}(?:#{1,6}[ \t]+|>[ \t]?|[-*+][ \t]+(?:\[[ xX]\][ \t]+)?|\d{1,9}[.)][ \t]+)/,
          '',
        )
        .replace(/^ {0,3}(?:=+|-+|(?:[-*_][ \t]*){3,})[ \t]*$/, '')
        .replace(/<[^>]+>/g, ' ')
        .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
        .replace(/!?\[([^\]]*)\]\[[^\]]*\]/g, '$1')
        .replace(/\|/g, ' ')
        .replace(/[*_~`]+/g, ''),
    )
    .join('\n');
}

/** The status bar text: words and characters, and the selection's words when there is one. */
export function formatCounts(
  t: (key: string, values?: Record<string, string | number>) => string,
  total: TextCounts,
  selection: TextCounts | null,
): string {
  const base = t('wordCount', { words: total.words, characters: total.characters });
  if (!selection || selection.characters === 0) return base;
  return `${base} ${t('selectionCount', { words: selection.words, characters: selection.characters })}`;
}
