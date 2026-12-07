import { describe, expect, it } from 'vitest';
import { ScrollbackBuffer } from './scrollback';

describe('ScrollbackBuffer', () => {
  it('keeps everything under the limit', () => {
    const buffer = new ScrollbackBuffer(10);
    buffer.append('abc');
    buffer.append('def');
    expect(buffer.snapshot()).toBe('abcdef');
    expect(buffer.length).toBe(6);
  });

  it('drops the oldest output first, trimming a partial chunk', () => {
    const buffer = new ScrollbackBuffer(5);
    buffer.append('abc');
    buffer.append('def');
    expect(buffer.snapshot()).toBe('bcdef');
    buffer.append('gh');
    expect(buffer.snapshot()).toBe('defgh');
    expect(buffer.length).toBe(5);
  });

  it('keeps only the tail of a chunk larger than the limit', () => {
    const buffer = new ScrollbackBuffer(4);
    buffer.append('ab');
    buffer.append('0123456789');
    expect(buffer.snapshot()).toBe('6789');
  });

  it('ignores empty chunks and can be cleared', () => {
    const buffer = new ScrollbackBuffer(4);
    buffer.append('');
    expect(buffer.snapshot()).toBe('');
    buffer.append('xy');
    buffer.clear();
    expect(buffer.snapshot()).toBe('');
    expect(buffer.length).toBe(0);
  });

  it('rejects a limit that is not a positive integer', () => {
    expect(() => new ScrollbackBuffer(0)).toThrow(RangeError);
    expect(() => new ScrollbackBuffer(1.5)).toThrow(RangeError);
  });
});
