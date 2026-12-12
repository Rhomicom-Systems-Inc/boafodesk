import { describe, expect, it } from 'vitest';
import { prettyJson } from './json-format';

describe('prettyJson', () => {
  it('indents objects and arrays', () => {
    expect(prettyJson('{"a":1,"b":[1,2],"c":{}}')).toBe(
      '{\n  "a": 1,\n  "b": [\n    1,\n    2\n  ],\n  "c": {}\n}',
    );
  });

  it('keeps big numbers, escapes and strings with structure characters as they are', () => {
    const text = '{"id":12345678901234567890,"s":"a,{b}:\\"c\\""}';
    const out = prettyJson(text);
    expect(out).toContain('12345678901234567890');
    expect(out).toContain('"a,{b}:\\"c\\""');
    expect(JSON.parse(out ?? '')).toEqual(JSON.parse(text));
  });

  it('returns null for text that is not JSON', () => {
    expect(prettyJson('{"a":')).toBeNull();
    expect(prettyJson('<html></html>')).toBeNull();
  });
});
