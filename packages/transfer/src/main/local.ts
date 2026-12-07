import type { Dirent, Stats } from 'node:fs';
import { lstat, readdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { RemoteEntry } from '@kentedesk/contracts';
import { sortEntries } from '../paths';

function typeOf(info: Stats): RemoteEntry['type'] {
  if (info.isDirectory()) return 'directory';
  if (info.isFile()) return 'file';
  if (info.isSymbolicLink()) return 'symlink';
  return 'other';
}

/**
 * One level of a local folder, shaped like a remote listing: folders first,
 * then by name. Symlinks are reported as links, not followed. Entries that
 * vanish while the folder is read are left out.
 */
export async function listLocalFolder(
  path: string,
): Promise<{ path: string; entries: RemoteEntry[] }> {
  const folder = resolve(path);
  const names: Dirent[] = await readdir(folder, { withFileTypes: true });
  const entries: RemoteEntry[] = [];
  await Promise.all(
    names.map(async (dirent) => {
      try {
        const info = await lstat(join(folder, dirent.name));
        entries.push({
          name: dirent.name,
          type: typeOf(info),
          size: info.isFile() ? info.size : 0,
          mtimeMs: info.mtimeMs,
          mode: info.mode & 0o7777,
        });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
    }),
  );
  return { path: folder, entries: sortEntries(entries) };
}
