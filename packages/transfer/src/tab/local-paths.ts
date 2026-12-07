/**
 * Local path helpers for the local pane. The renderer has no node:path, and
 * the separator depends on the platform main runs on (KentedeskApi.platform).
 */

const isWindows = (platform: string): boolean => platform === 'win32';

export function localSeparator(platform: string): string {
  return isWindows(platform) ? '\\' : '/';
}

/** True for "/" or, on Windows, a drive root such as "C:\" or a share root. */
export function isLocalRoot(path: string, platform: string): boolean {
  if (!isWindows(platform)) return path === '/';
  return /^[A-Za-z]:\\?$/.test(path) || /^\\\\[^\\]+\\[^\\]+\\?$/.test(path);
}

export function isAbsoluteLocal(path: string, platform: string): boolean {
  if (!isWindows(platform)) return path.startsWith('/');
  return /^[A-Za-z]:[\\/]/.test(path) || path.startsWith('\\\\');
}

/** Removes trailing separators, except the one a root needs. */
function trimEnd(path: string, platform: string): string {
  const separators = isWindows(platform) ? /[\\/]+$/ : /\/+$/;
  const trimmed = path.replace(separators, '');
  if (!isWindows(platform)) return trimmed === '' ? '/' : trimmed;
  if (/^[A-Za-z]:$/.test(trimmed)) return `${trimmed}\\`;
  return trimmed;
}

export function joinLocal(folder: string, name: string, platform: string): string {
  const separator = localSeparator(platform);
  return folder.endsWith(separator) ? `${folder}${name}` : `${folder}${separator}${name}`;
}

export function parentLocal(path: string, platform: string): string {
  const trimmed = trimEnd(path, platform);
  if (isLocalRoot(trimmed, platform)) return trimmed;
  const index = isWindows(platform)
    ? Math.max(trimmed.lastIndexOf('\\'), trimmed.lastIndexOf('/'))
    : trimmed.lastIndexOf('/');
  if (index < 0) return trimmed;
  const parent = trimmed.slice(0, index);
  if (!isWindows(platform)) return parent === '' ? '/' : parent;
  if (/^[A-Za-z]:$/.test(parent)) return `${parent}\\`;
  // "\\server\share\folder" goes up to the share root, never to "\\server".
  if (/^\\\\[^\\]+$/.test(parent)) return trimmed;
  return parent;
}

/** What the user typed in the path field: an absolute path, or a name relative to `current`. */
export function resolveTypedLocal(current: string, typed: string, platform: string): string {
  const text = typed.trim();
  if (text === '') return current;
  if (isAbsoluteLocal(text, platform)) return trimEnd(text, platform);
  if (text === '..') return parentLocal(current, platform);
  return joinLocal(current, text, platform);
}

/** Last part of a local path. */
export function localBaseName(path: string, platform: string): string {
  const trimmed = trimEnd(path, platform);
  const index = isWindows(platform)
    ? Math.max(trimmed.lastIndexOf('\\'), trimmed.lastIndexOf('/'))
    : trimmed.lastIndexOf('/');
  return index < 0 ? trimmed : trimmed.slice(index + 1);
}
