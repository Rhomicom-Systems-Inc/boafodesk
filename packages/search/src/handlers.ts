import { randomUUID } from 'node:crypto';
import { chmod, lstat, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { TextDecoder } from 'node:util';
import type { MainRegistry, PathAccess, TextMatch, TextSearchQuery } from '@kentedesk/contracts';
import { compileGlobs } from './glob';
import { compilePattern, findMatches, replaceInText } from './text-match';
import { walkFiles } from './walk';

/** Files bigger than this are not searched or changed. */
export const MAX_FILE_BYTES = 5 * 1024 * 1024;
/** Search stops after this many matches in total. */
export const MAX_MATCHES = 10_000;
/** How many leading bytes are checked for a NUL byte to detect binary files. */
const BINARY_SNIFF_BYTES = 8192;

interface RunningSearch {
  readonly windowId: number;
  cancelled: boolean;
  /** True when the window is gone, so no events are sent. */
  silent: boolean;
}

export interface SearchHandlers {
  /** Cancels every search of a window. Call when the window closes. */
  cancelWindow(windowId: number): void;
}

function isInside(folder: string, path: string): boolean {
  const rel = relative(folder, path);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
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

type ReadResult = { text: string } | { skipped: true };

/** Reads a file as UTF-8 text, or reports that it should be skipped (too big, binary, not UTF-8). */
async function readTextFile(path: string, keepBom: boolean): Promise<ReadResult> {
  const info = await stat(path);
  if (!info.isFile() || info.size > MAX_FILE_BYTES) return { skipped: true };
  const buffer = await readFile(path);
  const head = buffer.subarray(0, BINARY_SNIFF_BYTES);
  if (head.includes(0)) return { skipped: true };
  try {
    const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: keepBom });
    return { text: decoder.decode(buffer) };
  } catch {
    return { skipped: true };
  }
}

/** Writes through a temp file in the same folder, then renames it over the original. */
async function writeAtomically(path: string, text: string): Promise<void> {
  const info = await stat(path);
  const temp = join(dirname(path), `.${basename(path)}.${randomUUID().slice(0, 8)}.kdtmp`);
  try {
    await writeFile(temp, text, { encoding: 'utf8', mode: info.mode & 0o7777 });
    await chmod(temp, info.mode & 0o7777);
    await rename(temp, path);
  } catch (error) {
    await rm(temp, { force: true });
    throw error;
  }
}

const yieldToEventLoop = (): Promise<void> => new Promise((done) => setImmediate(done));

export function registerSearchHandlers(registry: MainRegistry): SearchHandlers {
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
    const include = compileGlobs(query.include);
    const exclude = compileGlobs(query.exclude);
    let filesSearched = 0;
    let total = 0;
    let truncated = false;
    let error: string | undefined;
    try {
      for (const root of roots) {
        if (search.cancelled || truncated) break;
        await walkFiles(
          root,
          {
            isCancelled: () => search.cancelled || truncated,
            skip: (rel, isDirectory) =>
              (exclude ? exclude(rel) : false) ||
              (!isDirectory && include !== null && !include(rel)),
          },
          async (file) => {
            if (search.cancelled || truncated) return;
            filesSearched++;
            let matches: TextMatch[] = [];
            try {
              const read = await readTextFile(file.path, false);
              if (!('skipped' in read)) {
                const remaining = MAX_MATCHES - total;
                matches = findMatches(read.text, regex, remaining + 1);
                if (matches.length > remaining) {
                  matches = matches.slice(0, remaining);
                  truncated = true;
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
                  matches,
                });
              }
            }
            await yieldToEventLoop();
          },
        );
      }
    } catch (caught) {
      error = caught instanceof Error ? caught.message : String(caught);
    } finally {
      searches.delete(searchId);
    }
    if (search.silent) return;
    registry.send(search.windowId, 'search:done', {
      searchId,
      filesSearched,
      truncated,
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
    const search: RunningSearch = { windowId: sender.windowId, cancelled: false, silent: false };
    const compiled = compilePattern(request);
    searches.set(searchId, search);
    // Start after the response is on its way, so the renderer knows the id before events arrive.
    setImmediate(() => {
      if ('error' in compiled) {
        searches.delete(searchId);
        registry.send(sender.windowId, 'search:done', {
          searchId,
          filesSearched: 0,
          truncated: false,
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
    if (search && search.windowId === sender.windowId) search.cancelled = true;
  });

  registry.handle('search:replace', async (request) => {
    const compiled = compilePattern(request.query);
    if ('error' in compiled) throw new Error(compiled.error);
    let filesChanged = 0;
    let replacements = 0;
    const failures: string[] = [];
    for (const path of request.paths) {
      try {
        const safe = await requireInsideProject(paths(), path);
        if ((await lstat(safe)).isSymbolicLink()) throw new Error('Symbolic links are not changed');
        const read = await readTextFile(safe, true);
        if ('skipped' in read) continue;
        const result = replaceInText(
          read.text,
          compiled.regex,
          request.replacement,
          !request.query.isRegex,
        );
        if (result.count === 0) continue;
        await writeAtomically(safe, result.text);
        filesChanged++;
        replacements += result.count;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        failures.push(`${path}: ${message}`);
        console.warn(`search:replace failed for ${path}: ${message}`);
      }
    }
    if (failures.length > 0 && failures.length === request.paths.length) {
      throw new Error(`Could not change any file. ${failures[0]}`);
    }
    return { filesChanged, replacements };
  });

  return {
    cancelWindow(windowId) {
      for (const search of searches.values()) {
        if (search.windowId === windowId) {
          search.cancelled = true;
          search.silent = true;
        }
      }
    },
  };
}
