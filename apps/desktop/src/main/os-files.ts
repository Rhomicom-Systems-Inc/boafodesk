import { stat } from 'node:fs/promises';
import { isAbsolute, resolve } from 'node:path';
import { z } from 'zod';

/** Most paths one app:openFiles event carries (its schema's limit). */
const MAX_PATHS_PER_EVENT = 100;

/**
 * The file paths on a command line: everything after the executable (and,
 * when Electron runs the app from source, after the app folder) that is not
 * a flag, resolved against `cwd`. Whether each is a file is checked later.
 */
export function pathsFromArgv(
  argv: readonly string[],
  options: { readonly defaultApp: boolean; readonly cwd: string },
): string[] {
  const args = argv.slice(options.defaultApp ? 2 : 1);
  return args
    .filter((arg) => arg !== '' && !arg.startsWith('-'))
    .map((arg) => (isAbsolute(arg) ? resolve(arg) : resolve(options.cwd, arg)));
}

/**
 * What a second launch passes to the first through requestSingleInstanceLock:
 * its paths, already resolved against its own working folder.
 */
export const secondInstanceDataSchema = z.object({
  paths: z.array(z.string().min(1).max(4096)).max(1000),
});
export type SecondInstanceData = z.infer<typeof secondInstanceDataSchema>;

export async function isExistingFile(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile();
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR' || code === 'EACCES' || code === 'EPERM') {
      return false;
    }
    throw error;
  }
}

export interface OsFileOpenerDeps {
  /** True if `path` is a file. Folders and missing paths are ignored. */
  isFile(path: string): Promise<boolean>;
  /** A window whose renderer is ready for app:openFiles, preferring the focused one. */
  readyWindow(): number | undefined;
  /** True while any window is open, ready or not. */
  hasWindow(): boolean;
  /** Opens the saved windows, or a new one. Called when files arrive and no window is open. */
  openWindow(): void;
  /** Grants the paths and sends them to the window as app:openFiles. */
  deliver(windowId: number, paths: readonly string[]): void;
  onError(error: unknown): void;
}

/**
 * Files the OS asked the app to open: on the first launch's command line, from
 * a second launch, or through macOS open-file. They wait until the app has
 * started and a window's renderer is ready, then go to that window.
 */
export class OsFileOpener {
  private queued: string[] = [];
  private started = false;

  constructor(private readonly deps: OsFileOpenerDeps) {}

  /** Queues the paths that are files. Safe to call before the app is ready. */
  add(paths: readonly string[]): void {
    if (paths.length === 0) return;
    void Promise.all(paths.map((path) => this.deps.isFile(path)))
      .then((checks) => {
        this.queued.push(...paths.filter((_path, index) => checks[index]));
      })
      .catch((error: unknown) => this.deps.onError(error))
      .finally(() => this.flush());
  }

  /** Call once windows were restored at startup. */
  start(): void {
    this.started = true;
    this.flush();
  }

  /** Call when a window's renderer is ready. */
  flush(): void {
    if (!this.started || this.queued.length === 0) return;
    const target = this.deps.readyWindow();
    if (target === undefined) {
      if (!this.deps.hasWindow()) this.deps.openWindow();
      return;
    }
    const paths = [...new Set(this.queued)];
    this.queued = [];
    for (let i = 0; i < paths.length; i += MAX_PATHS_PER_EVENT) {
      this.deps.deliver(target, paths.slice(i, i + MAX_PATHS_PER_EVENT));
    }
  }
}
