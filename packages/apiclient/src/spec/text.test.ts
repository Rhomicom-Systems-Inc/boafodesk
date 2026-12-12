import { describe, expect, it } from 'vitest';
import { clip, jsonText, own, plain } from './text';

describe('spec text helpers', () => {
  it('strips control characters but keeps line breaks and tabs', () => {
    expect(plain('a\u0000b\u001bc\n\td', 100)).toBe('abc\n\td');
    expect(plain(5, 100)).toBeNull();
  });

  it('clips with an ellipsis', () => {
    expect(clip('abcdef', 4)).toBe('abc…');
    expect(clip('abc', 4)).toBe('abc');
  });

  it('pretty-prints JSON and stops at the limit', () => {
    expect(jsonText({ a: [1, 'x'], b: {} }, 1000)).toBe(
      JSON.stringify({ a: [1, 'x'], b: {} }, null, 2),
    );
    const long = jsonText(
      Array.from({ length: 100_000 }, (_, i) => i),
      50,
    );
    expect(long).toHaveLength(50);
    expect(long.endsWith('…')).toBe(true);
  });

  it('reads own properties only', () => {
    expect(own({}, 'toString')).toBeUndefined();
    expect(own(JSON.parse('{"__proto__": 1}'), '__proto__')).toBe(1);
  });
});
