import { readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { FolderEntry, PathAccess } from '@boafodesk/contracts';

/** Operating system clutter that is never shown in the file tree. */
const HIDDEN_NAMES: ReadonlySet<string> = new Set(['.DS_Store', 'Thumbs.db']);

/** Folders first, then names without regard to case. Ties keep a stable order. */
export function compareEntries(a: FolderEntry, b: FolderEntry): number {
  if (a.isDirectory !== b.isDirectory) return a.isDirectory ? -1 : 1;
  const x = a.name.toLowerCase();
  const y = b.name.toLowerCase();
  if (x !== y) return x < y ? -1 : 1;
  return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
}

/**
 * One level of a folder, sorted. A symlink is listed as what it points at,
 * and left out when it points outside the paths the user granted or is
 * broken, so the tree never offers a way out of a project folder.
 */
export async function listFolder(path: string, access: PathAccess): Promise<FolderEntry[]> {
  const dirents = await readdir(path, { withFileTypes: true });
  const entries: FolderEntry[] = [];
  for (const dirent of dirents) {
    if (HIDDEN_NAMES.has(dirent.name)) continue;
    if (dirent.isSymbolicLink()) {
      const full = join(path, dirent.name);
      if (!access.isAllowed(full)) continue;
      try {
        entries.push({ name: dirent.name, isDirectory: (await stat(full)).isDirectory() });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
      continue;
    }
    entries.push({ name: dirent.name, isDirectory: dirent.isDirectory() });
  }
  return entries.sort(compareEntries);
}
