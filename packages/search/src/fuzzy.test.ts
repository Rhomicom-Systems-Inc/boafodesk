import { describe, expect, it } from 'vitest';
import { fuzzyMatch, fuzzyMatchPath, rankFuzzy } from './fuzzy';

function rankPaths(query: string, paths: string[]): string[] {
  return rankFuzzy(paths, query, (p) => p, fuzzyMatchPath).map((r) => r.item);
}

describe('fuzzyMatch', () => {
  it('returns null when the query is not a subsequence', () => {
    expect(fuzzyMatch('xyz', 'abc')).toBeNull();
    expect(fuzzyMatch('ba', 'ab')).toBeNull();
    expect(fuzzyMatch('abcd', 'abc')).toBeNull();
  });

  it('matches everything for an empty query', () => {
    expect(fuzzyMatch('', 'anything')).toEqual({ score: 0, indices: [] });
  });

  it('returns the matched positions', () => {
    expect(fuzzyMatch('wbtsx', 'Workbench.tsx')?.indices).toEqual([0, 4, 10, 11, 12]);
  });

  it('ignores case but prefers the exact case', () => {
    const exact = fuzzyMatch('Foo', 'Foo');
    const folded = fuzzyMatch('foo', 'Foo');
    expect(exact).not.toBeNull();
    expect(folded).not.toBeNull();
    expect((exact?.score ?? 0) > (folded?.score ?? 0)).toBe(true);
  });

  it('scores consecutive characters above scattered ones', () => {
    const together = fuzzyMatch('abc', 'xxabcxx')?.score ?? 0;
    const apart = fuzzyMatch('abc', 'xaxbxcx')?.score ?? 0;
    expect(together).toBeGreaterThan(apart);
  });

  it('scores word starts above the middle of a word', () => {
    const starts = fuzzyMatch('fb', 'foo-bar')?.score ?? 0;
    const middle = fuzzyMatch('fb', 'fxxxbxx')?.score ?? 0;
    expect(starts).toBeGreaterThan(middle);
  });

  it('treats camel case humps as word starts', () => {
    const hump = fuzzyMatch('gt', 'goToLine')?.score ?? 0;
    const flat = fuzzyMatch('gt', 'gotoline')?.score ?? 0;
    expect(hump).toBeGreaterThan(flat);
  });

  it('ignores spaces in the query', () => {
    expect(fuzzyMatch('new tab', 'New tab')).not.toBeNull();
    expect(fuzzyMatch('new tab', 'newtab')).not.toBeNull();
  });
});

describe('fuzzyMatchPath and rankFuzzy', () => {
  it('ranks Workbench.tsx first for wbtsx', () => {
    const ranked = rankPaths('wbtsx', [
      'packages/workspace/src/controller.ts',
      'packages/workspace/src/Workbench.tsx',
      'apps/desktop/src/renderer/web-bits/test-six-x.ts',
      'docs/wb-notes.txt',
    ]);
    expect(ranked[0]).toBe('packages/workspace/src/Workbench.tsx');
  });

  it('puts an exact file name above a deep path and a longer name', () => {
    const ranked = rankPaths('main.ts', [
      'packages/very/deep/nested/folder/domain.test.ts',
      'a/b/c/d/e/main.ts',
      'src/main.ts',
      'main.ts',
      'src/main.tsx',
    ]);
    expect(ranked[0]).toBe('main.ts');
    expect(ranked.indexOf('src/main.ts')).toBeLessThan(ranked.indexOf('src/main.tsx'));
    expect(ranked.indexOf('src/main.ts')).toBeLessThan(ranked.indexOf('a/b/c/d/e/main.ts'));
    expect(ranked.indexOf('a/b/c/d/e/main.ts')).toBeLessThan(
      ranked.indexOf('packages/very/deep/nested/folder/domain.test.ts'),
    );
  });

  it('prefers a file name match over a folder name match', () => {
    const ranked = rankPaths('util', ['util/index.ts', 'src/util.ts']);
    expect(ranked[0]).toBe('src/util.ts');
  });

  it('keeps the original order for equal scores', () => {
    const ranked = rankFuzzy(['b1', 'a1'], '1', (s) => s).map((r) => r.item);
    expect(ranked).toEqual(['b1', 'a1']);
  });

  it('keeps everything, in order, for an empty query', () => {
    expect(rankFuzzy(['x', 'y'], '', (s) => s).map((r) => r.item)).toEqual(['x', 'y']);
  });
});
