import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { walkFiles } from './walk';

let root: string;

async function put(relative: string, content = 'x'): Promise<void> {
  const target = join(root, relative);
  await mkdir(join(target, '..'), { recursive: true });
  await writeFile(target, content);
}

async function list(options: Parameters<typeof walkFiles>[1] = {}): Promise<string[]> {
  const found: string[] = [];
  await walkFiles(root, options, (file) => {
    found.push(file.relative);
  });
  return found.sort();
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'kd-walk-'));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('walkFiles', () => {
  it('lists files with forward slashes and skips .git and node_modules', async () => {
    await put('a.txt');
    await put('src/b.ts');
    await put('src/deep/c.ts');
    await put('.git/config');
    await put('node_modules/pkg/index.js');
    await put('src/node_modules/pkg/index.js');
    expect(await list()).toEqual(['a.txt', 'src/b.ts', 'src/deep/c.ts']);
  });

  it('applies the root .gitignore', async () => {
    await put('.gitignore', 'dist/\n*.log\n!keep.log\n/rootonly.txt\n');
    await put('dist/out.js');
    await put('a.log');
    await put('keep.log');
    await put('rootonly.txt');
    await put('sub/rootonly.txt');
    await put('src/dist/x.js');
    expect(await list()).toEqual(['.gitignore', 'keep.log', 'sub/rootonly.txt']);
  });

  it('applies nested .gitignore files relative to their own folder', async () => {
    await put('pkg/.gitignore', '/build\n*.tmp\n');
    await put('pkg/build/o.js');
    await put('pkg/src/build/keep.js');
    await put('pkg/a.tmp');
    await put('build/o.js');
    await put('b.tmp');
    expect(await list()).toEqual([
      'b.tmp',
      'build/o.js',
      'pkg/.gitignore',
      'pkg/src/build/keep.js',
    ]);
  });

  it('lets a nested .gitignore re-include what the parent ignored', async () => {
    await put('.gitignore', '*.gen\n');
    await put('sub/.gitignore', '!keep.gen\n');
    await put('sub/keep.gen');
    await put('sub/drop.gen');
    await put('top.gen');
    expect(await list()).toEqual(['.gitignore', 'sub/.gitignore', 'sub/keep.gen']);
  });

  it('never follows symlinks', async () => {
    await put('real/file.txt');
    await mkdir(join(root, 'outside'), { recursive: true });
    await put('outside/secret.txt');
    try {
      await symlink(join(root, 'outside'), join(root, 'real', 'link'));
      await symlink(join(root, 'outside', 'secret.txt'), join(root, 'filelink.txt'));
    } catch {
      return;
    }
    expect(await list({ skip: (relative) => relative.startsWith('outside') })).toEqual([
      'real/file.txt',
    ]);
  });

  it('honors the skip callback for folders and files', async () => {
    await put('a/x.ts');
    await put('b/y.ts');
    await put('b/z.md');
    expect(
      await list({
        skip: (relative, isDir) => (isDir ? relative === 'a' : relative.endsWith('.md')),
      }),
    ).toEqual(['b/y.ts']);
  });

  it('stops at the file limit and reports it', async () => {
    for (const name of ['a', 'b', 'c', 'd']) await put(`${name}.txt`);
    const found: string[] = [];
    const result = await walkFiles(root, { maxFiles: 3 }, (file) => {
      found.push(file.relative);
    });
    expect(result).toEqual({ count: 3, truncated: true });
    expect(found).toHaveLength(3);
  });

  it('does not report truncation when the count equals the limit', async () => {
    await put('a.txt');
    await put('b.txt');
    const result = await walkFiles(root, { maxFiles: 2 }, () => undefined);
    expect(result).toEqual({ count: 2, truncated: false });
  });

  it('stops when cancelled', async () => {
    await put('a.txt');
    await put('b.txt');
    let seen = 0;
    await walkFiles(root, { isCancelled: () => seen >= 1 }, () => {
      seen++;
    });
    expect(seen).toBe(1);
  });
});
