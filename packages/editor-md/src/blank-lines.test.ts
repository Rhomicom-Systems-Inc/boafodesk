import { describe, expect, it } from 'vitest';
import { type BlockSpan, restoreBlankLines } from './blank-lines';

/** Splits on blank lines: enough for these tests, where every block is one paragraph. */
function split(text: string): BlockSpan[] {
  const spans: BlockSpan[] = [];
  const pattern = /[^\n]+(?:\n[^\n]+)*/g;
  for (const match of text.matchAll(pattern)) {
    spans.push({ type: 'paragraph', start: match.index, end: match.index + match[0].length });
  }
  return spans;
}

describe('restoreBlankLines', () => {
  it('puts back the gaps around an edited block', () => {
    const source = 'a\n\n\n\nb\n\n\nc\n';
    expect(restoreBlankLines(source, 'a\n\nb!\n\nc\n', split)).toBe('a\n\n\n\nb!\n\n\nc\n');
  });

  it('leaves output alone when the source had no blank-line runs', () => {
    const output = 'a\n\nb!\n';
    expect(restoreBlankLines('a\n\nb\n', output, split)).toBe(output);
  });

  it('never shrinks a gap', () => {
    const source = 'a\n\n\nb\n';
    const output = 'a\n\n\n\n\nb!\n';
    expect(restoreBlankLines(source, output, split)).toBe(output);
  });

  it('does not touch gaps between two kept blocks or two edited blocks', () => {
    const source = 'a\n\n\nb\n\n\nc\n\n\nd\n';
    expect(restoreBlankLines(source, 'a\n\n\nb\n\nx\n\ny\n', split)).toBe('a\n\n\nb\n\n\nx\n\ny\n');
  });

  it('gives up when the result splits differently', () => {
    const source = 'a\n\n\nb\n';
    const types = (text: string) =>
      split(text).map((span, at) => ({
        ...span,
        type: at === 0 && text.includes('\n\n\n') ? 'other' : 'paragraph',
      }));
    expect(restoreBlankLines(source, 'a\n\nb!\n', types)).toBe('a\n\nb!\n');
  });
});
