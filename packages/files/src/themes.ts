import { readdir, readFile, realpath, stat } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { isInside, isCaseInsensitive } from './paths';

/** Themes larger than this are refused; a style sheet has no reason to be bigger. */
export const MAX_THEME_BYTES = 1024 * 1024;

export interface ThemeInfo {
  readonly id: string;
  readonly name: string;
}

/** The user's CSS themes: every `.css` file directly in `folder`, by name. */
export async function listThemes(folder: string): Promise<ThemeInfo[]> {
  let dirents;
  try {
    dirents = await readdir(folder, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
  return dirents
    .filter((d) => (d.isFile() || d.isSymbolicLink()) && d.name.toLowerCase().endsWith('.css'))
    .map((d) => ({ id: d.name, name: d.name.slice(0, -4) }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** True if `id` names a file directly in the themes folder. */
export function isThemeId(id: string): boolean {
  return (
    id === basename(id) &&
    !/[/\\]/.test(id) &&
    !id.startsWith('.') &&
    id.toLowerCase().endsWith('.css')
  );
}

/** Reads one theme. The file must really be inside `folder`, even through a symlink. */
export async function readTheme(folder: string, id: string): Promise<string> {
  if (!isThemeId(id)) throw new Error('Not a theme file name');
  const real = await realpath(join(folder, id));
  if (!isInside(real, await realpath(folder), isCaseInsensitive())) {
    throw new Error('The theme is outside the themes folder');
  }
  const info = await stat(real);
  if (!info.isFile()) throw new Error('The theme is not a file');
  if (info.size > MAX_THEME_BYTES) throw new Error('The theme file is too large');
  return readFile(real, 'utf8');
}
