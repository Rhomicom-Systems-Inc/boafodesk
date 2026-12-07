import { describe, expect, it } from 'vitest';
import { compileGlobs, globToRegExp, splitGlobList } from './glob';

const matches = (glob: string, path: string): boolean => globToRegExp(glob).test(path);

describe('globToRegExp', () => {
  it('matches a star within one path segment', () => {
    expect(matches('src/*.ts', 'src/a.ts')).toBe(true);
    expect(matches('src/*.ts', 'src/deep/a.ts')).toBe(false);
  });

  it('matches double star across segments', () => {
    expect(matches('src/**/*.ts', 'src/a.ts')).toBe(true);
    expect(matches('src/**/*.ts', 'src/a/b/c.ts')).toBe(true);
    expect(matches('src/**', 'src/a/b/c.ts')).toBe(true);
    expect(matches('src/**/*.ts', 'lib/a.ts')).toBe(false);
  });

  it('matches a single character with a question mark', () => {
    expect(matches('a?.md', 'ab.md')).toBe(true);
    expect(matches('a?.md', 'a.md')).toBe(false);
    expect(matches('a?.md', 'a/.md')).toBe(false);
  });

  it('expands braces, including nested ones', () => {
    expect(matches('*.{ts,tsx}', 'a.tsx')).toBe(true);
    expect(matches('*.{ts,tsx}', 'a.js')).toBe(false);
    expect(matches('{src,lib}/**/*.{ts,{js,mjs}}', 'lib/x/y.mjs')).toBe(true);
    expect(matches('{src,lib}/**/*.{ts,{js,mjs}}', 'docs/x/y.mjs')).toBe(false);
  });

  it('treats an unclosed brace as plain text', () => {
    expect(matches('a{b', 'a{b')).toBe(true);
  });

  it('matches a pattern without a slash at any depth', () => {
    expect(matches('*.md', 'a.md')).toBe(true);
    expect(matches('*.md', 'docs/guide/a.md')).toBe(true);
    expect(matches('dist', 'packages/x/dist/out.js')).toBe(true);
  });

  it('anchors a pattern with a slash at the folder root', () => {
    expect(matches('docs/*.md', 'docs/a.md')).toBe(true);
    expect(matches('docs/*.md', 'x/docs/a.md')).toBe(false);
    expect(matches('/readme.md', 'readme.md')).toBe(true);
    expect(matches('/readme.md', 'x/readme.md')).toBe(false);
  });

  it('matches everything inside a matched folder', () => {
    expect(matches('docs', 'docs/a/b.md')).toBe(true);
    expect(matches('docs/', 'docs/a/b.md')).toBe(true);
    expect(matches('doc', 'docs/a.md')).toBe(false);
  });

  it('escapes regular expression characters', () => {
    expect(matches('a+b(1).txt', 'a+b(1).txt')).toBe(true);
    expect(matches('a.txt', 'axtxt')).toBe(false);
  });

  it('strips a leading dot slash', () => {
    expect(matches('./src/*.ts', 'src/a.ts')).toBe(true);
  });
});

describe('compileGlobs', () => {
  it('returns null for an empty list', () => {
    expect(compileGlobs([])).toBeNull();
    expect(compileGlobs(['  ', ''])).toBeNull();
  });

  it('is true when any glob matches', () => {
    const matcher = compileGlobs(['*.ts', 'docs/**']);
    expect(matcher?.('a/b.ts')).toBe(true);
    expect(matcher?.('docs/x.md')).toBe(true);
    expect(matcher?.('src/x.md')).toBe(false);
  });
});

describe('splitGlobList', () => {
  it('splits on commas outside braces and trims', () => {
    expect(splitGlobList('*.ts, *.{js,mjs} ,, docs/**')).toEqual(['*.ts', '*.{js,mjs}', 'docs/**']);
    expect(splitGlobList('')).toEqual([]);
  });
});
