import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { compareEntries, listFolder } from './folders';
import { PathAccessService } from './paths';

describe('compareEntries', () => {
  it('puts folders first, then sorts names without case', () => {
    const entries = [
      { name: 'b.txt', isDirectory: false },
      { name: 'Zeta', isDirectory: true },
      { name: 'A.txt', isDirectory: false },
      { name: 'alpha', isDirectory: true },
      { name: 'a.txt', isDirectory: false },
    ];
    expect(entries.sort(compareEntries).map((e) => e.name)).toEqual([
      'alpha',
      'Zeta',
      'A.txt',
      'a.txt',
      'b.txt',
    ]);
  });
});

describe('listFolder', () => {
  let root: string;
  let project: string;
  let access: PathAccessService;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'kd-folders-'));
    project = join(root, 'project');
    mkdirSync(join(project, 'sub'), { recursive: true });
    mkdirSync(join(root, 'outside'));
    mkdirSync(join(root, 'userData'));
    writeFileSync(join(project, 'readme.md'), '');
    writeFileSync(join(project, '.DS_Store'), '');
    writeFileSync(join(project, 'Thumbs.db'), '');
    writeFileSync(join(project, '.gitignore'), '');
    symlinkSync(join(root, 'outside'), join(project, 'out-link'));
    symlinkSync(join(project, 'sub'), join(project, 'sub-link'));
    symlinkSync(join(project, 'missing'), join(project, 'broken-link'));
    access = new PathAccessService(join(root, 'userData'), false);
    access.addProject(project);
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it('lists one level, hides clutter and symlinks that leave the grants', async () => {
    expect(await listFolder(project, access)).toEqual([
      { name: 'sub', isDirectory: true },
      { name: 'sub-link', isDirectory: true },
      { name: '.gitignore', isDirectory: false },
      { name: 'readme.md', isDirectory: false },
    ]);
  });
});
