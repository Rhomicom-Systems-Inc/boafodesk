import { readFile, readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import ignore, { type Ignore } from 'ignore';

/** Most files a walk reports before it stops and says it was cut short. */
export const MAX_WALK_FILES = 200_000;

/** Folders never entered, whatever the .gitignore files say. */
const ALWAYS_SKIPPED = new Set(['.git', 'node_modules']);

/** A .gitignore bigger than this is not read. */
const MAX_GITIGNORE_BYTES = 1024 * 1024;

export interface WalkedFile {
  /** Absolute path. */
  readonly path: string;
  /** Relative to the walk root, with forward slashes. */
  readonly relative: string;
}

export interface WalkOptions {
  /** Return true to leave a file or folder out. `relative` uses forward slashes. */
  skip?(relative: string, isDirectory: boolean): boolean;
  isCancelled?(): boolean;
  maxFiles?: number;
}

interface IgnoreLevel {
  /** Folder of the .gitignore, relative to the walk root, '' for the root. */
  readonly base: string;
  readonly rules: Ignore;
}

async function loadGitignore(folder: string): Promise<Ignore | null> {
  const file = join(folder, '.gitignore');
  try {
    const info = await stat(file);
    if (!info.isFile() || info.size > MAX_GITIGNORE_BYTES) return null;
    return ignore().add(await readFile(file, 'utf8'));
  } catch {
    // No readable .gitignore here, which is the normal case.
    return null;
  }
}

/** The innermost .gitignore with an opinion on the path decides, as git does. */
function isIgnored(
  levels: readonly IgnoreLevel[],
  relative: string,
  isDirectory: boolean,
): boolean {
  for (let i = levels.length - 1; i >= 0; i--) {
    const level = levels[i] as IgnoreLevel;
    const inside = level.base === '' ? relative : relative.slice(level.base.length + 1);
    const result = level.rules.test(isDirectory ? `${inside}/` : inside);
    if (result.ignored) return true;
    if (result.unignored) return false;
  }
  return false;
}

/**
 * Visits every regular file under `root` depth first, in name order. Never
 * follows symlinks, skips .git, node_modules and anything a .gitignore (the
 * root's or a nested one) excludes. Resolves with the number of files visited
 * and whether it stopped at the file limit.
 */
export async function walkFiles(
  root: string,
  options: WalkOptions,
  visit: (file: WalkedFile) => void | Promise<void>,
): Promise<{ count: number; truncated: boolean }> {
  const maxFiles = options.maxFiles ?? MAX_WALK_FILES;
  let count = 0;
  let truncated = false;

  const walk = async (folder: string, base: string, parents: readonly IgnoreLevel[]) => {
    const own = await loadGitignore(folder);
    const levels = own ? [...parents, { base, rules: own }] : parents;
    let entries;
    try {
      entries = await readdir(folder, { withFileTypes: true });
    } catch {
      // A folder that cannot be read (permissions, removed meanwhile) is left out.
      return;
    }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      if (truncated || options.isCancelled?.()) return;
      if (entry.isSymbolicLink()) continue;
      const isDirectory = entry.isDirectory();
      if (!isDirectory && !entry.isFile()) continue;
      if (isDirectory && ALWAYS_SKIPPED.has(entry.name)) continue;
      const relative = base === '' ? entry.name : `${base}/${entry.name}`;
      if (isIgnored(levels, relative, isDirectory)) continue;
      if (options.skip?.(relative, isDirectory)) continue;
      if (isDirectory) {
        await walk(join(folder, entry.name), relative, levels);
      } else {
        if (count >= maxFiles) {
          truncated = true;
          return;
        }
        count++;
        await visit({ path: join(folder, entry.name), relative });
      }
    }
  };

  await walk(root, '', []);
  return { count, truncated };
}
