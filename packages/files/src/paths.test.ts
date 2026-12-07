import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { canonicalPath, isInside, MAX_GRANTS, PathAccessService } from './paths';

let root: string;
let userData: string;
let work: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'kd-paths-'));
  userData = join(root, 'userData');
  work = join(root, 'work');
  mkdirSync(userData);
  mkdirSync(join(work, 'project', 'src'), { recursive: true });
  mkdirSync(join(work, 'secret'));
  writeFileSync(join(work, 'project', 'src', 'a.ts'), 'a');
  writeFileSync(join(work, 'secret', 'key'), 'k');
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe('isInside', () => {
  it('compares whole segments', () => {
    expect(isInside('/a/b', '/a/b', false)).toBe(true);
    expect(isInside('/a/b/c', '/a/b', false)).toBe(true);
    expect(isInside('/a/bc', '/a/b', false)).toBe(false);
    expect(isInside('/a', '/a/b', false)).toBe(false);
  });

  it('treats the root as containing everything', () => {
    expect(isInside('/x/y', '/', false)).toBe(true);
  });

  it('ignores case only when asked', () => {
    expect(isInside('/A/B/c', '/a/b', true)).toBe(true);
    expect(isInside('/A/B/c', '/a/b', false)).toBe(false);
  });
});

describe('canonicalPath', () => {
  it('removes .. and follows symlinks of existing parts', () => {
    const link = join(work, 'link');
    symlinkSync(join(work, 'secret'), link);
    const real = canonicalPath(join(work, 'secret'));
    expect(canonicalPath(join(work, 'project', '..', 'secret'))).toBe(real);
    expect(canonicalPath(join(link, 'key'))).toBe(join(real, 'key'));
  });

  it('keeps parts that do not exist yet', () => {
    const real = canonicalPath(join(work, 'project'));
    expect(canonicalPath(join(work, 'project', 'new', 'file.md'))).toBe(
      join(real, 'new', 'file.md'),
    );
  });
});

describe('PathAccessService', () => {
  it('allows nothing at first', () => {
    const access = new PathAccessService(userData, false);
    expect(access.isAllowed(join(work, 'project', 'src', 'a.ts'))).toBe(false);
    expect(access.projectFolders()).toEqual([]);
  });

  it('allows paths inside a project folder only', () => {
    const access = new PathAccessService(userData, false);
    access.addProject(join(work, 'project'));
    expect(access.isAllowed(join(work, 'project', 'src', 'a.ts'))).toBe(true);
    expect(access.isAllowed(join(work, 'project', 'src', 'new.ts'))).toBe(true);
    expect(access.isAllowed(join(work, 'secret', 'key'))).toBe(false);
    expect(access.isAllowed(join(work, 'project', '..', 'secret', 'key'))).toBe(false);
  });

  it('does not let a granted folder allow a sibling with a longer name', () => {
    mkdirSync(join(work, 'projectx'));
    const access = new PathAccessService(userData, false);
    access.addProject(join(work, 'project'));
    expect(access.isAllowed(join(work, 'projectx'))).toBe(false);
  });

  it('refuses a symlink inside a project that points outside it', () => {
    symlinkSync(join(work, 'secret'), join(work, 'project', 'escape'));
    symlinkSync(join(work, 'secret', 'key'), join(work, 'project', 'key-link'));
    const access = new PathAccessService(userData, false);
    access.addProject(join(work, 'project'));
    expect(access.isAllowed(join(work, 'project', 'escape', 'key'))).toBe(false);
    expect(access.isAllowed(join(work, 'project', 'key-link'))).toBe(false);
    expect(access.isAllowed(join(work, 'project', 'escape', 'not-yet.txt'))).toBe(false);
  });

  it('allows a symlink that stays inside the project', () => {
    symlinkSync(join(work, 'project', 'src'), join(work, 'project', 'src-link'));
    const access = new PathAccessService(userData, false);
    access.addProject(join(work, 'project'));
    expect(access.isAllowed(join(work, 'project', 'src-link', 'a.ts'))).toBe(true);
  });

  it('allows a granted file but not its neighbours', () => {
    const access = new PathAccessService(userData, false);
    access.grant(join(work, 'secret', 'key'));
    expect(access.isAllowed(join(work, 'secret', 'key'))).toBe(true);
    expect(access.isAllowed(join(work, 'secret', 'other'))).toBe(false);
    expect(access.isAllowed(join(work, 'secret'))).toBe(false);
  });

  it('refuses relative paths', () => {
    const access = new PathAccessService(userData, false);
    access.addProject(join(work, 'project'));
    expect(access.isAllowed('src/a.ts')).toBe(false);
    expect(() => access.grant('a.ts')).toThrow();
  });

  it('compares without case when the platform does', () => {
    const access = new PathAccessService(userData, true);
    access.addProject(join(work, 'project'));
    const upper = join(canonicalPath(work), 'PROJECT', 'src', 'a.ts');
    expect(access.isAllowed(upper)).toBe(true);
  });

  it('persists grants and projects with atomic writes', () => {
    const first = new PathAccessService(userData, false);
    first.grant(join(work, 'secret', 'key'));
    const folder = first.addProject(join(work, 'project'));
    const second = new PathAccessService(userData, false);
    expect(second.isAllowed(join(work, 'secret', 'key'))).toBe(true);
    expect(second.projectFolders()).toEqual([folder]);
    const stored = JSON.parse(readFileSync(join(userData, 'grants.json'), 'utf8')) as unknown;
    expect(stored).toEqual({ version: 1, paths: [canonicalPath(join(work, 'secret', 'key'))] });
  });

  it('does not store a grant already covered by another', () => {
    const access = new PathAccessService(userData, false);
    access.grant(join(work, 'secret'));
    access.grant(join(work, 'secret', 'key'));
    const stored = JSON.parse(readFileSync(join(userData, 'grants.json'), 'utf8')) as {
      paths: string[];
    };
    expect(stored.paths).toHaveLength(1);
  });

  it('drops the oldest grants past the limit', () => {
    const access = new PathAccessService(userData, false, 3);
    for (let i = 0; i < 4; i++) access.grant(join(work, `f${i}`));
    expect(access.isAllowed(join(work, 'f0'))).toBe(false);
    expect(access.isAllowed(join(work, 'f1'))).toBe(true);
    expect(access.isAllowed(join(work, 'f3'))).toBe(true);
    expect(MAX_GRANTS).toBeGreaterThan(1000);
  });

  it('removes a project folder given any path to it', () => {
    const access = new PathAccessService(userData, false);
    access.addProject(join(work, 'project'));
    access.addProject(join(work, 'project'));
    expect(access.projectFolders()).toHaveLength(1);
    access.removeProject(join(work, 'project', 'src', '..'));
    expect(access.projectFolders()).toEqual([]);
    expect(access.isAllowed(join(work, 'project', 'src', 'a.ts'))).toBe(false);
  });

  it('starts empty when a stored file is damaged', () => {
    writeFileSync(join(userData, 'projects.json'), '{not json');
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const access = new PathAccessService(userData, false);
    expect(access.projectFolders()).toEqual([]);
    expect(error).toHaveBeenCalled();
    error.mockRestore();
  });
});
