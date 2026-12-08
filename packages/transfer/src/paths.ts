import type { RemoteEntry } from '@boafodesk/contracts';

/** Cleans a POSIX path: collapses "//", removes "." and resolves "..". Relative paths stay relative. */
export function normalizeRemotePath(path: string): string {
  if (path === '') return '.';
  const absolute = path.startsWith('/');
  const parts: string[] = [];
  for (const part of path.split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') {
      const last = parts.at(-1);
      if (last !== undefined && last !== '..') parts.pop();
      else if (!absolute) parts.push('..');
      continue;
    }
    parts.push(part);
  }
  if (absolute) return `/${parts.join('/')}`;
  return parts.length > 0 ? parts.join('/') : '.';
}

/** Joins a name or relative path to a folder. An absolute `name` replaces the folder. */
export function joinRemotePath(folder: string, name: string): string {
  if (name.startsWith('/')) return normalizeRemotePath(name);
  return normalizeRemotePath(`${folder}/${name}`);
}

/** The folder that contains `path`. The parent of "/" is "/". */
export function parentRemotePath(path: string): string {
  return normalizeRemotePath(`${normalizeRemotePath(path)}/..`);
}

/** The last part of a path, or the path itself for "/". */
export function remoteBaseName(path: string): string {
  const normalized = normalizeRemotePath(path);
  if (normalized === '/' || normalized === '.') return normalized;
  return normalized.slice(normalized.lastIndexOf('/') + 1);
}

/** Resolves text typed in the path field against the current folder. */
export function resolveTypedPath(current: string, typed: string): string {
  const text = typed.trim();
  if (text === '') return current;
  return joinRemotePath(current, text);
}

/** True if `name` can be the name of one new file or folder. */
export function isValidEntryName(name: string): boolean {
  return (
    name !== '' && name !== '.' && name !== '..' && !name.includes('/') && !name.includes('\0')
  );
}

/** Folders first, then by name without regard to case. */
export function sortEntries(entries: readonly RemoteEntry[]): RemoteEntry[] {
  const isFolder = (entry: RemoteEntry): number => (entry.type === 'directory' ? 0 : 1);
  return [...entries].sort(
    (a, b) =>
      isFolder(a) - isFolder(b) ||
      a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }) ||
      (a.name < b.name ? -1 : a.name > b.name ? 1 : 0),
  );
}

const UNITS = ['B', 'KB', 'MB', 'GB', 'TB'] as const;

/** "1.5 MB" style size. */
export function formatSize(bytes: number): string {
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < UNITS.length - 1) {
    value /= 1024;
    unit += 1;
  }
  const text = unit === 0 || value >= 10 ? String(Math.round(value)) : value.toFixed(1);
  return `${text} ${UNITS[unit]}`;
}
