import { describe, expect, it } from 'vitest';
import { countText, formatCounts, markdownToPlainText } from './word-count';

describe('countText', () => {
  it('counts words and characters without line breaks', () => {
    expect(countText('Hello, world!\nTwo')).toEqual({ words: 3, characters: 16 });
  });

  it('counts an emoji with modifiers as one character', () => {
    expect(countText('a 👍🏽').characters).toBe(3);
  });

  it('counts nothing in empty text', () => {
    expect(countText('')).toEqual({ words: 0, characters: 0 });
  });
});

describe('markdownToPlainText', () => {
  it('keeps the text a reader sees', () => {
    const md =
      '---\ntitle: x\n---\n# Head\n\n- [x] task **bold**\n\n[link](http://a.b) ![img](i.png)\n\n```js\nlet a;\n```\n\n[ref]: http://x\n';
    const words = countText(markdownToPlainText(md)).words;
    expect(markdownToPlainText(md)).not.toContain('http');
    expect(words).toBe(7);
  });
});

describe('formatCounts', () => {
  const t = (key: string, values?: Record<string, string | number>) =>
    `${key}:${values?.['words']}/${values?.['characters']}`;

  it('adds the selection only when there is one', () => {
    expect(formatCounts(t, { words: 2, characters: 9 }, null)).toBe('wordCount:2/9');
    expect(formatCounts(t, { words: 2, characters: 9 }, { words: 1, characters: 4 })).toBe(
      'wordCount:2/9 selectionCount:1/4',
    );
  });
});
