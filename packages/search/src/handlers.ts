import { randomUUID } from 'node:crypto';
import { chmod, lstat, open, readFile, realpath, rename, rm, stat } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { TextDecoder } from 'node:util';
import type {
  MainRegistry,
  PathAccess,
  SkippedFile,
  TextMatch,
  TextSearchQuery,
} from '@boafodesk/contracts';
import { compileGlobs } from './glob';
import { MatchRunner, type WorkerLike } from './match-runner';
import { compilePattern } from './text-match';
import { walkFiles } from './walk';

/** Files bigger than this are not searched or changed. */
export const MAX_FILE_BYTES = 5 * 1024 * 1024;
/** Search stops after this many matches in total. */
export const MAX_MATCHES = 10_000;
/** How many leading bytes are checked for a NUL byte to detect binary files. */
const BINARY_SNIFF_BYTES = 8192;

/** Most skipped files listed in search:done. The rest are only counted. */
const MAX_LISTED_SKIPPED = 100;
/** A search that times out on this many files is stopped: the pattern is too slow to be useful. */
const MAX_TIMEOUTS = 20;

interface RunningSearch {
  readonly windowId: number;
  readonly runner: MatchRunner;
  cancelled: boolean;
  /** True when the window is gone, so no events are sent. */
  silent: boolean;
}

export interface SearchOptions {
  /** Starts a matching worker thread. Main passes a real Worker. */
  createWorker(): WorkerLike;
  /** Time one file may take to match. Defaults to 2 seconds. */
  budgetMs?: number;
  /** Called after Replace all wrote a file, with its modified time after the write. */
  onWritten?(path: string, mtimeMs: number): void;
}

export interface SearchHandlers {
  /** Cancels every search of a window. Call when the window closes. */
  cancelWindow(windowId: number): void;
}

function isInside(folder: string, path: string): boolean {
  const rel = relative(folder, path);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

/** Real paths of the open project folders, skipping any that no longer exist. */
async function realProjectFolders(paths: PathAccess): Promise<string[]> {
  const folders: string[] = [];
  for (const folder of paths.projectFolders()) {
    try {
      folders.push(await realpath(folder));
    } catch {
      // A project folder that is gone cannot hold a search root.
    }
  }
  return folders;
}

/**
 * Throws unless `path` is granted by PathAccess and, after resolving
 * symlinks, lies inside an open project folder.
 */
async function requireInsideProject(paths: PathAccess, path: string): Promise<string> {
  if (!isAbsolute(path)) throw new Error('The path must be absolute');
  const resolved = resolve(path);
  if (!paths.isAllowed(resolved)) throw new Error('This path is not open in the app');
  let real: string;
  try {
    real = await realpath(resolved);
  } catch {
    throw new Error('This path does not exist');
  }
  const folders = await realProjectFolders(paths);
  if (!folders.some((folder) => isInside(folder, real))) {
    throw new Error('This path is outside the open project folders');
  }
  return resolved;
}

type ReadResult = { text: string; mtimeMs: number } | { skipped: true };

/** Reads a file as UTF-8 text, or reports that it should be skipped (too big, binary, not UTF-8). */
async function readTextFile(path: string, keepBom: boolean): Promise<ReadResult> {
  const info = await stat(path);
  if (!info.isFile() || info.size > MAX_FILE_BYTES) return { skipped: true };
  const buffer = await readFile(path);
  const head = buffer.subarray(0, BINARY_SNIFF_BYTES);
  if (head.includes(0)) return { skipped: true };
  try {
    const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: keepBom });
    return { text: decoder.decode(buffer), mtimeMs: info.mtimeMs };
  } catch {
    return { skipped: true };
  }
}

/**
 * Writes through a temp file in the same folder, flushes it to disk, then
 * renames it over the original, so a crash leaves either the old or the new
 * content. Keeps the file mode.
 */
async function writeAtomically(path: string, text: string): Promise<void> {
  const info = await stat(path);
  const mode = info.mode & 0o7777;
  const temp = join(dirname(path), `.${basename(path)}.${randomUUID().slice(0, 8)}.kdtmp`);
  try {
    const handle = await open(temp, 'wx', mode);
    try {
      await handle.writeFile(text, 'utf8');
      await handle.sync();
    } finally {
      await handle.close();
    }
    await chmod(temp, mode);
    await rename(temp, path);
  } catch (error) {
    await rm(temp, { force: true });
    throw error;
  }
}

const yieldToEventLoop = (): Promise<void> => new Promise((done) => setImmediate(done));

export function registerSearchHandlers(
  registry: MainRegistry,
  options: SearchOptions,
): SearchHandlers {
  const searches = new Map<string, RunningSearch>();

  const paths = (): PathAccess => registry.service('paths');

  const validateRoots = async (roots: readonly string[]): Promise<string[]> => {
    const valid: string[] = [];
    for (const root of roots) valid.push(await requireInsideProject(paths(), root));
    return valid;
  };

  const runSearch = async (
    searchId: string,
    search: RunningSearch,
    query: TextSearchQuery,
    roots: readonly string[],
    regex: RegExp,
  ): Promise<void> => {
    const { source, flags } = regex;
    const include = compileGlobs(query.include);
    const exclude = compileGlobs(query.exclude);
    let filesSearched = 0;
    let total = 0;
    let truncated = false;
    let error: string | undefined;
    const skipped: SkippedFile[] = [];
    let skippedCount = 0;
    let tooSlow = false;
    try {
      for (const root of roots) {
        if (search.cancelled || truncated || tooSlow) break;
        await walkFiles(
          root,
          {
            isCancelled: () => search.cancelled || truncated || tooSlow,
            skip: (rel, isDirectory) =>
              (exclude ? exclude(rel) : false) ||
              (!isDirectory && include !== null && !include(rel)),
          },
          async (file) => {
            if (search.cancelled || truncated || tooSlow) return;
            filesSearched++;
            let matches: TextMatch[] = [];
            let mtimeMs = 0;
            try {
              const read = await readTextFile(file.path, false);
              if (!('skipped' in read)) {
                mtimeMs = read.mtimeMs;
                const remaining = MAX_MATCHES - total;
                const result = await search.runner.run({
                  type: 'search',
                  text: read.text,
                  source,
                  flags,
                  limit: remaining + 1,
                });
                if (!result.ok) {
                  if (result.reason === 'timeout') {
                    skippedCount++;
                    if (skipped.length < MAX_LISTED_SKIPPED) {
                      skipped.push({ path: file.path, reason: 'timeout' });
                    }
                    if (skippedCount >= MAX_TIMEOUTS) tooSlow = true;
                  }
                } else if (result.response.type === 'search') {
                  matches = result.response.matches;
                  if (matches.length > remaining) {
                    matches = matches.slice(0, remaining);
                    truncated = true;
                  }
                }
              }
            } catch {
              // A file that vanished or cannot be read is not part of the results.
            }
            if (matches.length > 0) {
              total += matches.length;
              if (!search.cancelled && !search.silent) {
                registry.send(search.windowId, 'search:result', {
                  searchId,
                  path: file.path,
                  mtimeMs,
                  matches,
                });
              }
            }
            await yieldToEventLoop();
          },
        );
      }
      if (tooSlow) error = 'The pattern is too slow. Try a simpler one.';
    } catch (caught) {
      error = caught instanceof Error ? caught.message : String(caught);
    } finally {
      searches.delete(searchId);
      search.runner.stop();
    }
    if (search.silent) return;
    registry.send(search.windowId, 'search:done', {
      searchId,
      filesSearched,
      truncated,
      skipped,
      skippedCount,
      ...(error !== undefined ? { error } : {}),
    });
  };

  registry.handle('search:listFiles', async (request) => {
    const [root] = await validateRoots([request.root]);
    const files: string[] = [];
    const { truncated } = await walkFiles(root as string, {}, (file) => {
      files.push(file.relative);
    });
    files.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    return { files, truncated };
  });

  registry.handle('search:start', async (request, sender) => {
    const roots = await validateRoots(request.roots);
    const searchId = randomUUID();
    const search: RunningSearch = {
      windowId: sender.windowId,
      runner: new MatchRunner(options.createWorker, options.budgetMs),
      cancelled: false,
      silent: false,
    };
    const compiled = compilePattern(request);
    searches.set(searchId, search);
    // Start after the response is on its way, so the renderer knows the id before events arrive.
    setImmediate(() => {
      if ('error' in compiled) {
        searches.delete(searchId);
        search.runner.stop();
        registry.send(sender.windowId, 'search:done', {
          searchId,
          filesSearched: 0,
          truncated: false,
          skipped: [],
          skippedCount: 0,
          error: compiled.error,
        });
        return;
      }
      void runSearch(searchId, search, request, roots, compiled.regex);
    });
    return { searchId };
  });

  registry.handle('search:cancel', (request, sender) => {
    const search = searches.get(request.searchId);
    if (search && search.windowId === sender.windowId) {
      search.cancelled = true;
      search.runner.stop();
    }
  });

  registry.handle('search:replace', async (request) => {
    const compiled = compilePattern(request.query);
    if ('error' in compiled) throw new Error(compiled.error);
    const { source, flags } = compiled.regex;
    const runner = new MatchRunner(options.createWorker, options.budgetMs);
    let filesChanged = 0;
    let replacements = 0;
    const failed: { path: string; message: string }[] = [];
    const skipped: SkippedFile[] = [];
    try {
      for (const file of request.files) {
        try {
          const safe = await requireInsideProject(paths(), file.path);
          if ((await lstat(safe)).isSymbolicLink()) {
            throw new Error('Symbolic links are not changed');
          }
          const before = await stat(safe);
          if (before.mtimeMs !== file.mtimeMs) {
            skipped.push({ path: file.path, reason: 'changed' });
            continue;
          }
          const read = await readTextFile(safe, true);
          if ('skipped' in read) {
            skipped.push({ path: file.path, reason: 'notText' });
            continue;
          }
          const result = await runner.run({
            type: 'replace',
            text: read.text,
            source,
            flags,
            replacement: request.replacement,
            literal: !request.query.isRegex,
          });
          if (!result.ok) {
            skipped.push({ path: file.path, reason: 'timeout' });
            continue;
          }
          if (result.response.type !== 'replace' || result.response.count === 0) continue;
          if ((await stat(safe)).mtimeMs !== before.mtimeMs) {
            skipped.push({ path: file.path, reason: 'changed' });
            continue;
          }
          await writeAtomically(safe, result.response.text);
          if (options.onWritten) {
            const { mtimeMs } = await stat(safe);
            options.onWritten(file.path, mtimeMs);
            if (safe !== file.path) options.onWritten(safe, mtimeMs);
          }
          filesChanged++;
          replacements += result.response.count;
        } catch (error) {
          failed.push({
            path: file.path,
            message: error instanceof Error ? error.message : String(error),
          });
        }
      }
    } finally {
      runner.stop();
    }
    return { filesChanged, replacements, failed, skipped };
  });

  return {
    cancelWindow(windowId) {
      for (const search of searches.values()) {
        if (search.windowId === windowId) {
          search.cancelled = true;
          search.silent = true;
          search.runner.stop();
        }
      }
    },
  };
}
