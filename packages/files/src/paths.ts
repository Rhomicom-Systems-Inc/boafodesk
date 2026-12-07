import {
  closeSync,
  fsyncSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeSync,
} from 'node:fs';
import { randomBytes } from 'node:crypto';
import { basename, dirname, join, parse, resolve, sep } from 'node:path';
import { z } from 'zod';
import type { PathAccess } from '@kentedesk/contracts';

/** Oldest grants are dropped past this count so the file cannot grow without end. */
export const MAX_GRANTS = 5000;

const grantsFileSchema = z.object({ version: z.literal(1), paths: z.array(z.string()) });
const projectsFileSchema = z.object({ version: z.literal(1), folders: z.array(z.string()) });

/** True where the usual file system ignores letter case (macOS and Windows). */
export function isCaseInsensitive(platform: NodeJS.Platform = process.platform): boolean {
  return platform === 'darwin' || platform === 'win32';
}

/**
 * The real location of `path`: resolved to absolute, with `..` removed and
 * symlinks followed for every part that exists. The parts that do not exist
 * yet (a file about to be created) are appended unchanged, so a new file in
 * a granted folder is still checked against where that folder really is.
 */
export function canonicalPath(path: string): string {
  const absolute = resolve(path);
  const missing: string[] = [];
  let current = absolute;
  for (;;) {
    try {
      const real = realpathSync.native(current);
      return missing.length === 0 ? real : join(real, ...missing.reverse());
    } catch (error) {
      if (!isMissing(error)) throw error;
      const parent = dirname(current);
      if (parent === current) return absolute;
      missing.push(basename(current));
      current = parent;
    }
  }
}

function isMissing(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  return code === 'ENOENT' || code === 'ENOTDIR';
}

/**
 * True if `child` is `parent` or lies inside it. Compares whole path
 * segments, so /a/b does not contain /a/bc. Both paths must be canonical.
 */
export function isInside(child: string, parent: string, caseInsensitive: boolean): boolean {
  const c = caseInsensitive ? child.toLowerCase() : child;
  const p = caseInsensitive ? parent.toLowerCase() : parent;
  if (c === p) return true;
  // A root such as "/" or "C:\" already ends with the separator.
  const prefix = p.endsWith(sep) ? p : p + sep;
  return c.startsWith(prefix);
}

/** Writes a small file so a crash leaves either the old or the new content. */
export function writeFileAtomicSync(path: string, content: string): void {
  const temp = join(dirname(path), `.${basename(path)}.${randomBytes(6).toString('hex')}.tmp`);
  const fd = openSync(temp, 'wx', 0o600);
  try {
    writeSync(fd, content);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  try {
    renameSync(temp, path);
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  }
}

function readJson<T>(path: string, schema: z.ZodType<T>): T | null {
  let raw: string;
  try {
    raw = readFileSync(path, 'utf8');
  } catch (error) {
    if (isMissing(error)) return null;
    throw error;
  }
  const parsed = schema.safeParse(JSON.parse(raw));
  if (!parsed.success) throw new Error(`Unexpected content in ${path}`);
  return parsed.data;
}

/**
 * Decides which paths renderers may reach: files and folders the user chose
 * in a dialog or dropped on a window, and everything inside a project
 * folder. Both lists are stored in user data so restored tabs reopen.
 *
 * Every path is made canonical before it is stored or checked, so neither
 * `..` nor a symlink inside a granted folder can reach outside it.
 */
export class PathAccessService implements PathAccess {
  private grants: string[] = [];
  private projects: string[] = [];
  private readonly grantsFile: string;
  private readonly projectsFile: string;

  constructor(
    userDataDir: string,
    private readonly caseInsensitive = isCaseInsensitive(),
    private readonly maxGrants = MAX_GRANTS,
  ) {
    this.grantsFile = join(userDataDir, 'grants.json');
    this.projectsFile = join(userDataDir, 'projects.json');
    this.grants = this.load(this.grantsFile, grantsFileSchema)?.paths ?? [];
    this.projects = this.load(this.projectsFile, projectsFileSchema)?.folders ?? [];
  }

  isAllowed(path: string): boolean {
    if (!isAbsolutePath(path)) return false;
    const real = canonicalPath(path);
    return [...this.projects, ...this.grants].some((root) =>
      isInside(real, root, this.caseInsensitive),
    );
  }

  grant(path: string): void {
    if (!isAbsolutePath(path)) throw new Error('Only absolute paths can be granted');
    const real = canonicalPath(path);
    if (this.grants.some((root) => isInside(real, root, this.caseInsensitive))) return;
    this.grants.push(real);
    if (this.grants.length > this.maxGrants) {
      this.grants.splice(0, this.grants.length - this.maxGrants);
    }
    writeFileAtomicSync(this.grantsFile, JSON.stringify({ version: 1, paths: this.grants }));
  }

  projectFolders(): readonly string[] {
    return [...this.projects];
  }

  /** Adds a project folder. Returns the folder as stored (canonical). */
  addProject(path: string): string {
    if (!isAbsolutePath(path)) throw new Error('Project folders must be absolute paths');
    const real = canonicalPath(path);
    if (!this.projects.some((folder) => this.same(folder, real))) {
      this.projects.push(real);
      this.saveProjects();
    }
    return real;
  }

  /** Removes a project folder, given as stored or as any path to the same folder. */
  removeProject(path: string): void {
    const real = isAbsolutePath(path) ? canonicalPath(path) : path;
    const kept = this.projects.filter(
      (folder) => !this.same(folder, path) && !this.same(folder, real),
    );
    if (kept.length === this.projects.length) return;
    this.projects = kept;
    this.saveProjects();
  }

  private same(a: string, b: string): boolean {
    return this.caseInsensitive ? a.toLowerCase() === b.toLowerCase() : a === b;
  }

  private saveProjects(): void {
    writeFileAtomicSync(this.projectsFile, JSON.stringify({ version: 1, folders: this.projects }));
  }

  private load<T>(path: string, schema: z.ZodType<T>): T | null {
    try {
      return readJson(path, schema);
    } catch (error) {
      // A damaged file must not stop the app. The user grants again.
      console.error(`Could not read ${path}; starting with an empty list:`, error);
      return null;
    }
  }
}

function isAbsolutePath(path: string): boolean {
  return parse(path).root !== '';
}
