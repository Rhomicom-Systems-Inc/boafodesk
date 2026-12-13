import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import { basename, join, posix, win32 } from 'node:path';
import { z } from 'zod';
import {
  MAX_RECENT_FILES,
  recentFileSchema,
  type PathAccess,
  type RecentFile,
  type RecentFilesAccess,
} from '@boafodesk/contracts';
import { isCaseInsensitive, writeFileAtomicSync } from './paths';

const recentFileSchemaV1 = z.object({
  version: z.literal(1),
  files: z.array(recentFileSchema).max(MAX_RECENT_FILES),
});

export interface RecentFilesOptions {
  readonly platform?: NodeJS.Platform;
  /** True if `path` is a file that exists. Tests replace it. */
  readonly isFile?: (path: string) => Promise<boolean>;
  readonly newId?: () => string;
}

async function existingFile(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile();
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return false;
    throw error;
  }
}

/**
 * The recently opened files, newest first, kept in user data. A file joins
 * the list only when a renderer reports it opened in a tab and the user picked
 * it this session (open dialog, drop, the OS or the list itself), so page
 * script cannot put a path on the list or have main grant one through it.
 */
export class RecentFilesStore implements RecentFilesAccess {
  private files: RecentFile[];
  private enabled = true;
  private readonly picked = new Set<string>();
  private readonly listeners = new Set<() => void>();
  private readonly file: string;
  private readonly paths: typeof posix;
  private readonly insensitive: boolean;
  private readonly isFile: (path: string) => Promise<boolean>;
  private readonly newId: () => string;

  constructor(
    userDataDir: string,
    private readonly access: PathAccess,
    options: RecentFilesOptions = {},
  ) {
    const platform = options.platform ?? process.platform;
    this.paths = platform === 'win32' ? win32 : posix;
    this.insensitive = isCaseInsensitive(platform);
    this.isFile = options.isFile ?? existingFile;
    this.newId = options.newId ?? randomUUID;
    this.file = join(userDataDir, 'recent-files.json');
    this.files = this.load();
  }

  list(): readonly RecentFile[] {
    return this.enabled ? [...this.files] : [];
  }

  /** Turning the list off clears it. */
  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    if (!enabled) this.clear();
  }

  /** Marks a path the user picked in a dialog or dropped. The caller already granted it. */
  markPicked(path: string): void {
    this.picked.add(this.key(path));
  }

  notePicked(path: string): void {
    this.access.grant(path);
    this.markPicked(path);
  }

  /** Puts a file the user picked at the top of the list. Ignores any other path. */
  opened(path: string): void {
    if (!this.enabled || !this.paths.isAbsolute(path)) return;
    const resolved = this.paths.resolve(path);
    if (!this.picked.has(this.key(resolved))) return;
    const existing = this.files.find((entry) => this.key(entry.path) === this.key(resolved));
    const entry: RecentFile = {
      id: existing?.id ?? this.newId(),
      path: resolved,
      name: basename(resolved),
    };
    const rest = this.files.filter((item) => item !== existing);
    const next = [entry, ...rest].slice(0, MAX_RECENT_FILES);
    if (existing && this.files[0] === existing && next.length === this.files.length) return;
    this.files = next;
    this.changed();
  }

  async open(id: string): Promise<string | null> {
    if (!this.enabled) return null;
    const entry = this.files.find((item) => item.id === id);
    if (!entry) return null;
    if (!(await this.isFile(entry.path))) {
      this.files = this.files.filter((item) => item.id !== id);
      this.changed();
      return null;
    }
    this.notePicked(entry.path);
    return entry.path;
  }

  clear(): void {
    if (this.files.length === 0) return;
    this.files = [];
    this.changed();
  }

  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private key(path: string): string {
    const resolved = this.paths.resolve(path);
    return this.insensitive ? resolved.toLowerCase() : resolved;
  }

  private changed(): void {
    writeFileAtomicSync(this.file, JSON.stringify({ version: 1, files: this.files }));
    for (const listener of this.listeners) listener();
  }

  private load(): RecentFile[] {
    let raw: string;
    try {
      raw = readFileSync(this.file, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw error;
    }
    const parsed = recentFileSchemaV1.safeParse(JSON.parse(raw));
    if (!parsed.success) throw new Error(`Unexpected content in ${this.file}`);
    return parsed.data.files;
  }
}
