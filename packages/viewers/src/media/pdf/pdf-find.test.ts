import { describe, expect, it } from 'vitest';
import { findInPage, indexPage } from './pdf-find';

function index(runs: string[], endsLine: boolean[] = runs.map(() => false)) {
  return indexPage({ runs, endsLine });
}

describe('findInPage', () => {
  it('finds every match without overlap, ignoring case by default', () => {
    const matches = findInPage(2, index(['The Needle and', 'another needle']), 'needle', false);
    expect(matches).toHaveLength(2);
    expect(matches[0]).toMatchObject({
      page: 2,
      start: { run: 0, offset: 4 },
      end: { run: 0, offset: 10 },
    });
    expect(matches[1]).toMatchObject({ start: { run: 1, offset: 8 }, end: { run: 1, offset: 14 } });
  });

  it('respects the case option', () => {
    expect(findInPage(0, index(['Needle']), 'needle', true)).toHaveLength(0);
    expect(findInPage(0, index(['Needle']), 'Needle', true)).toHaveLength(1);
  });

  it('matches across runs and across a line break', () => {
    const joined = findInPage(0, index(['hello wor', 'ld'], [false, false]), 'world', false);
    expect(joined[0]).toMatchObject({ start: { run: 0, offset: 6 }, end: { run: 1, offset: 2 } });
    const wrapped = findInPage(0, index(['hello', 'world'], [true, false]), 'hello world', false);
    expect(wrapped).toHaveLength(1);
    expect(wrapped[0]?.end).toEqual({ run: 1, offset: 5 });
  });

  it('ends a match at the end of its last run when the line break space is the last character', () => {
    const matches = findInPage(0, index(['alpha', 'beta'], [true, false]), 'alpha ', false);
    expect(matches[0]?.end).toEqual({ run: 0, offset: 5 });
  });

  it('treats a non-breaking space as a space', () => {
    expect(findInPage(0, index(['a b']), 'a b', false)).toHaveLength(1);
  });

  it('finds nothing for an empty or blank query', () => {
    expect(findInPage(0, index(['abc']), '', false)).toEqual([]);
    expect(findInPage(0, index(['abc']), '   ', false)).toEqual([]);
  });
});
