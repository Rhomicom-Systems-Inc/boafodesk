import { describe, expect, it } from 'vitest';
import {
  MAX_PREVIEW_LENGTH,
  compilePattern,
  cutPreview,
  expandReplacement,
  findMatches,
  replaceInText,
} from './text-match';

function regexOf(
  pattern: string,
  options: { isRegex?: boolean; caseSensitive?: boolean; wholeWord?: boolean } = {},
): RegExp {
  const compiled = compilePattern({
    pattern,
    isRegex: options.isRegex ?? false,
    caseSensitive: options.caseSensitive ?? false,
    wholeWord: options.wholeWord ?? false,
  });
  if ('error' in compiled) throw new Error(compiled.error);
  return compiled.regex;
}

describe('compilePattern', () => {
  it('escapes a literal pattern', () => {
    const regex = regexOf('a.b(c)*');
    expect(regex.test('xa.b(c)*x')).toBe(true);
    regex.lastIndex = 0;
    expect(regex.test('aXb(c)*')).toBe(false);
  });

  it('is case insensitive unless asked', () => {
    expect(regexOf('Foo').test('foo')).toBe(true);
    expect(regexOf('Foo', { caseSensitive: true }).test('foo')).toBe(false);
  });

  it('treats the pattern as a regex when asked', () => {
    expect(regexOf('a.c', { isRegex: true }).test('abc')).toBe(true);
  });

  it('whole word keeps words apart', () => {
    const regex = regexOf('cat', { wholeWord: true });
    expect(regex.test('a cat sat')).toBe(true);
    regex.lastIndex = 0;
    expect(regex.test('concatenate')).toBe(false);
    regex.lastIndex = 0;
    expect(regex.test('cat_')).toBe(false);
  });

  it('whole word skips the constraint on a non-word edge', () => {
    const regex = regexOf('@user', { wholeWord: true });
    expect(regex.test('hi @user!')).toBe(true);
    regex.lastIndex = 0;
    expect(regex.test('a@user')).toBe(true);
    const call = regexOf('foo()', { wholeWord: true });
    expect(call.test('x foo() y')).toBe(true);
  });

  it('whole word wraps a regex', () => {
    const regex = regexOf('a|b', { isRegex: true, wholeWord: true });
    expect(regex.test('a')).toBe(true);
    regex.lastIndex = 0;
    expect(regex.test('xa')).toBe(false);
  });

  it('returns an error for an invalid regex instead of throwing', () => {
    const compiled = compilePattern({
      pattern: '(',
      isRegex: true,
      caseSensitive: false,
      wholeWord: false,
    });
    expect('error' in compiled && compiled.error.length > 0).toBe(true);
  });
});

describe('cutPreview', () => {
  it('keeps a short line whole', () => {
    expect(cutPreview('hello world', 6, 5)).toEqual({ preview: 'hello world', previewOffset: 6 });
  });

  it('cuts a long line around the match', () => {
    const line = `${'a'.repeat(1000)}NEEDLE${'b'.repeat(1000)}`;
    const { preview, previewOffset } = cutPreview(line, 1000, 6);
    expect(preview.length).toBe(MAX_PREVIEW_LENGTH);
    expect(preview.slice(previewOffset, previewOffset + 6)).toBe('NEEDLE');
  });

  it('stays inside the line at both ends', () => {
    const line = `NEEDLE${'b'.repeat(1000)}`;
    const head = cutPreview(line, 0, 6);
    expect(head.previewOffset).toBe(0);
    const tailLine = `${'b'.repeat(1000)}NEEDLE`;
    const tail = cutPreview(tailLine, 1000, 6);
    expect(tail.preview.length).toBe(MAX_PREVIEW_LENGTH);
    expect(tail.preview.slice(tail.previewOffset)).toBe('NEEDLE');
  });

  it('handles a match longer than the preview', () => {
    const line = 'x'.repeat(2000);
    const { preview, previewOffset } = cutPreview(line, 100, 1500);
    expect(preview.length).toBe(MAX_PREVIEW_LENGTH);
    expect(previewOffset).toBe(0);
  });
});

describe('findMatches', () => {
  it('reports line, column and length, 1-based', () => {
    const matches = findMatches('one\ntwo foo\r\nfoo foo', regexOf('foo'), 100);
    expect(matches.map((m) => [m.line, m.column, m.length])).toEqual([
      [2, 5, 3],
      [3, 1, 3],
      [3, 5, 3],
    ]);
    expect(matches[0]?.preview).toBe('two foo');
    expect(matches[0]?.previewOffset).toBe(4);
  });

  it('stops at the limit', () => {
    expect(findMatches('a a a a a', regexOf('a'), 3)).toHaveLength(3);
  });

  it('skips zero-length matches without looping', () => {
    const matches = findMatches('baab\n\nxx', regexOf('a*', { isRegex: true }), 100);
    expect(matches.map((m) => [m.line, m.column, m.length])).toEqual([[1, 2, 2]]);
    expect(findMatches('abc', regexOf('^', { isRegex: true }), 100)).toEqual([]);
    expect(findMatches('abc', regexOf('(?=b)', { isRegex: true }), 100)).toEqual([]);
  });

  it('does not match across lines', () => {
    expect(findMatches('a\nb', regexOf('a\\sb', { isRegex: true }), 10)).toEqual([]);
  });
});

describe('replaceInText', () => {
  it('keeps CRLF, LF and CR line endings', () => {
    const text = 'foo\r\nbar foo\nfoo\rend';
    const result = replaceInText(text, regexOf('foo'), 'X', true);
    expect(result.text).toBe('X\r\nbar X\nX\rend');
    expect(result.count).toBe(3);
  });

  it('keeps a BOM and lets ^ see the real line start', () => {
    const text = '﻿foo\r\nfoo';
    const result = replaceInText(text, regexOf('^foo', { isRegex: true }), 'bar', false);
    expect(result.text).toBe('﻿bar\r\nbar');
  });

  it('uses JavaScript replacement semantics for a regex', () => {
    const regex = regexOf('(\\w+)@(\\w+)', { isRegex: true });
    const result = replaceInText('a@b and c@d', regex, '$2 at $1 [$&] $$', false);
    expect(result.text).toBe('b at a [a@b] $ and d at c [c@d] $');
  });

  it('replaces literally when the pattern is not a regex', () => {
    const result = replaceInText('a.b', regexOf('a.b'), '$&$1', true);
    expect(result.text).toBe('$&$1');
  });

  it('leaves text without matches untouched and counts zero', () => {
    const result = replaceInText('nothing\r\nhere\r\n', regexOf('foo'), 'x', true);
    expect(result).toEqual({ text: 'nothing\r\nhere\r\n', count: 0 });
  });

  it('does not replace empty matches', () => {
    const result = replaceInText('baab', regexOf('a*', { isRegex: true }), '-', false);
    expect(result).toEqual({ text: 'b-b', count: 1 });
  });

  it('keeps a trailing line break', () => {
    expect(replaceInText('foo\n', regexOf('foo'), 'x', true).text).toBe('x\n');
  });
});

describe('expandReplacement', () => {
  it('handles named groups and unknown references', () => {
    const regex = regexOf('(?<k>\\w)(\\w)', { isRegex: true });
    const match = regex.exec('ab') as RegExpExecArray;
    expect(expandReplacement('$<k>-$2-$3-$<none>', match, 'ab')).toBe('a-b-$3-');
  });

  it('expands before and after text', () => {
    const regex = regexOf('b', { isRegex: true });
    const match = regex.exec('abc') as RegExpExecArray;
    expect(expandReplacement("[$`|$']", match, 'abc')).toBe('[a|c]');
  });
});
