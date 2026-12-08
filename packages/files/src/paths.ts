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
import { basename, dirname, join, posix, sep, win32 } from 'node:path';
import { z } from 'zod';
import type { PathAccess } from '@boafodesk/contracts';

/** Oldest grants are dropped past this count so the file cannot grow without end. */
export const MAX_GRANTS = 5000;

const grantSchema = z.object({ path: z.string(), real: z.string() });
const grantsFileSchema = z.object({ version: z.literal(2), grants: z.array(grantSchema) });
const projectsFileSchema = z.union([
  z.object({ version: z.literal(1), folders: z.array(z.string()) }),
  z.object({ version: z.literal(2), folders: z.array(grantSchema) }),
]);

/**
 * One granted file or folder, or one project folder: `path` as the user's
 * dialog or drop gave it (resolved, not followed), and `real`, where it
 * really is.
 */
type Grant = z.infer<typeof grantSchema>;

type Realpath = (path: string) => string;

/** Platform rules for path checks. Tests pass win32 rules on any machine. */
export interface PathRules {
  readonly platform: NodeJS.Platform;
  readonly realpath: Realpath;
}

const nativeRules: PathRules = { platform: process.platform, realpath: realpathSync.native };

function pathsFor(platform: NodeJS.Platform): typeof posix {
  return platform === 'win32' ? win32 : posix;
}

/**
 * True where canonical paths must be compared without case. Only Windows:
 * on macOS realpath already returns the real case of every existing part.
 */
export function isCaseInsensitive(platform: NodeJS.Platform = process.platform): boolean {
  return platform === 'win32';
}

/**
 * A UNC or device path (\\server\share, //server/share, \\?\, \\.\). Touching
 * one can open a network connection and send the user's credentials, so
 * such a path is never resolved on disk unless a grant names it.
 */
export function isDevicePath(path: string): boolean {
  return /^[\\/]{2}/.test(path);
}

/**
 * The real location of `path`: resolved to absolute, with `..` removed and
 * symlinks followed for every part that exists. The parts that do not exist
 * yet (a file about to be created) are appended unchanged, so a new file in
 * a granted folder is still checked against where that folder really is.
 */
export function canonicalPath(path: string, rules: PathRules = nativeRules): string {
  const paths = pathsFor(rules.platform);
  const absolute = paths.resolve(path);
  const missing: string[] = [];
  let current = absolute;
  for (;;) {
    try {
      const real = rules.realpath(current);
      return missing.length === 0 ? real : paths.join(real, ...missing.reverse());
    } catch (error) {
      if (!isMissing(error)) throw error;
      const parent = paths.dirname(current);
      if (parent === current) return absolute;
      missing.push(paths.basename(current));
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
 * segments, so /a/b does not contain /a/bc.
 */
export function isInside(
  child: string,
  parent: string,
  caseInsensitive: boolean,
  separator: string = sep,
): boolean {
  const c = caseInsensitive ? child.toLowerCase() : child;
  const p = caseInsensitive ? parent.toLowerCase() : parent;
  if (c === p) return true;
  // A root such as "/" or "C:\" already ends with the separator.
  const prefix = p.endsWith(separator) ? p : p + separator;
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
 * A request is first checked by its text alone, without touching the disk.
 * Only a path that passes is resolved through symlinks and checked again,
 * so neither `..` nor a symlink inside a granted folder can reach outside
 * it, and a path no grant names (such as a network share) is never opened.
 */
export class PathAccessService implements PathAccess {
  private grants: Grant[] = [];
  private projects: Grant[] = [];
  private readonly grantsFile: string;
  private readonly projectsFile: string;
  private readonly rules: PathRules;
  private readonly paths: typeof posix;
  private readonly maxGrants: number;

  constructor(userDataDir: string, options: { rules?: PathRules; maxGrants?: number } = {}) {
    this.rules = options.rules ?? nativeRules;
    this.paths = pathsFor(this.rules.platform);
    this.maxGrants = options.maxGrants ?? MAX_GRANTS;
    this.grantsFile = join(userDataDir, 'grants.json');
    this.projectsFile = join(userDataDir, 'projects.json');
    this.grants = this.load(this.grantsFile, grantsFileSchema)?.grants ?? [];
    const stored = this.load(this.projectsFile, projectsFileSchema);
    this.projects =
      stored === null
        ? []
        : stored.version === 1
          ? stored.folders.map((folder) => ({ path: folder, real: folder }))
          : stored.folders;
  }

  isAllowed(path: string): boolean {
    if (!this.paths.isAbsolute(path)) return false;
    const lexical = this.paths.resolve(path);
    const entries = [...this.projects, ...this.grants];
    const named = entries.flatMap((entry) => [entry.path, entry.real]);
    const insensitive = isCaseInsensitive(this.rules.platform);
    let passes = named.some((root) => this.inside(lexical, root, insensitive));
    // macOS: the text may differ from a grant only by case; realpath settles it.
    if (!passes && this.rules.platform === 'darwin' && !isDevicePath(path)) {
      passes = named.some((root) => this.inside(lexical, root, true));
    }
    if (!passes) return false;
    const real = canonicalPath(lexical, this.rules);
    return entries.some((entry) => this.inside(real, entry.real, insensitive));
  }

  grant(path: string): void {
    if (!this.paths.isAbsolute(path)) throw new Error('Only absolute paths can be granted');
    const grant = { path: this.paths.resolve(path), real: canonicalPath(path, this.rules) };
    const insensitive = isCaseInsensitive(this.rules.platform);
    const covered = this.grants.some(
      (g) =>
        this.inside(grant.real, g.real, insensitive) &&
        (this.inside(grant.path, g.path, insensitive) ||
          this.inside(grant.path, g.real, insensitive)),
    );
    if (covered) return;
    this.grants.push(grant);
    if (this.grants.length > this.maxGrants) {
      this.grants.splice(0, this.grants.length - this.maxGrants);
    }
    writeFileAtomicSync(this.grantsFile, JSON.stringify({ version: 2, grants: this.grants }));
  }

  projectFolders(): readonly string[] {
    return this.projects.map((project) => project.real);
  }

  /** Adds a project folder. Returns the folder as stored (canonical). */
  addProject(path: string): string {
    if (!this.paths.isAbsolute(path)) throw new Error('Project folders must be absolute paths');
    const real = canonicalPath(path, this.rules);
    if (!this.projects.some((project) => this.same(project.real, real))) {
      this.projects.push({ path: this.paths.resolve(path), real });
      this.saveProjects();
    }
    return real;
  }

  /** Removes a project folder, given as stored or as another path to the same folder. */
  removeProject(path: string): void {
    if (!this.paths.isAbsolute(path)) return;
    const lexical = this.paths.resolve(path);
    let kept = this.projects.filter(
      (project) => !this.same(project.path, lexical) && !this.same(project.real, lexical),
    );
    // Resolve on disk only when the text names no project, and never a network path.
    if (kept.length === this.projects.length && !isDevicePath(path)) {
      const real = canonicalPath(lexical, this.rules);
      kept = this.projects.filter((project) => !this.same(project.real, real));
    }
    if (kept.length === this.projects.length) return;
    this.projects = kept;
    this.saveProjects();
  }

  private inside(child: string, parent: string, caseInsensitive: boolean): boolean {
    return isInside(child, parent, caseInsensitive, this.paths.sep);
  }

  private same(a: string, b: string): boolean {
    return isCaseInsensitive(this.rules.platform) ? a.toLowerCase() === b.toLowerCase() : a === b;
  }

  private saveProjects(): void {
    writeFileAtomicSync(this.projectsFile, JSON.stringify({ version: 2, folders: this.projects }));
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
