/** Files of one project folder, as listed by main. */
export interface FolderFiles {
  readonly files: readonly string[];
  readonly truncated: boolean;
}

export interface IndexedFile {
  /** Project folder the file belongs to. */
  readonly root: string;
  /** Relative to `root`, forward slashes. */
  readonly relative: string;
}

interface Entry {
  files: readonly string[];
  loadedAt: number;
}

/** How long a file list is trusted before the palette asks main again. */
export const FILE_LIST_MAX_AGE_MS = 30_000;

/**
 * Keeps the file list of every project folder so go to anything answers
 * without waiting for the disk. Lists older than the max age are refreshed
 * when the palette opens, and served stale while the refresh runs.
 */
export class FileIndex {
  private readonly entries = new Map<string, Entry>();
  private readonly loading = new Map<string, Promise<void>>();

  constructor(
    private readonly listFiles: (root: string) => Promise<FolderFiles>,
    private readonly now: () => number = Date.now,
    private readonly maxAgeMs: number = FILE_LIST_MAX_AGE_MS,
  ) {}

  /** Forgets every list, e.g. when the project folders change. */
  invalidate(): void {
    this.entries.clear();
  }

  /** Starts loading lists that are missing or stale. Does not wait for them. */
  refreshStale(roots: readonly string[]): void {
    for (const root of roots) {
      const entry = this.entries.get(root);
      if (!entry || this.now() - entry.loadedAt > this.maxAgeMs) void this.load(root);
    }
  }

  /** Files of all `roots`. Waits only for roots that have no list yet. */
  async files(roots: readonly string[]): Promise<IndexedFile[]> {
    this.refreshStale(roots);
    const result: IndexedFile[] = [];
    for (const root of roots) {
      if (!this.entries.has(root)) await this.load(root);
      for (const relative of this.entries.get(root)?.files ?? []) result.push({ root, relative });
    }
    return result;
  }

  private load(root: string): Promise<void> {
    const running = this.loading.get(root);
    if (running) return running;
    const started = this.listFiles(root)
      .then((listing) => {
        this.entries.set(root, { files: listing.files, loadedAt: this.now() });
      })
      .catch(() => {
        // The folder may have been removed or become unreadable. It shows no files until the next refresh.
      })
      .finally(() => {
        this.loading.delete(root);
      });
    this.loading.set(root, started);
    return started;
  }
}
