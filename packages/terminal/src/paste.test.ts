import { describe, expect, it } from 'vitest';
import { countLines, hasMultipleLines } from './paste';

describe('hasMultipleLines', () => {
  it('is false for one line', () => {
    expect(hasMultipleLines('')).toBe(false);
    expect(hasMultipleLines('ls -la')).toBe(false);
  });

  it('is true for any line break', () => {
    expect(hasMultipleLines('a\nb')).toBe(true);
    expect(hasMultipleLines('a\r\nb')).toBe(true);
    expect(hasMultipleLines('a\rb')).toBe(true);
    expect(hasMultipleLines('rm -rf x\n')).toBe(true);
  });
});

describe('countLines', () => {
  it('counts lines and ignores a final line break', () => {
    expect(countLines('a')).toBe(1);
    expect(countLines('a\nb')).toBe(2);
    expect(countLines('a\r\nb\r\n')).toBe(2);
    expect(countLines('a\n\nb')).toBe(3);
  });
});
