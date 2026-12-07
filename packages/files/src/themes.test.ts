import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { isThemeId, listThemes, readTheme } from './themes';

let root: string;
let themes: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'kd-themes-'));
  themes = join(root, 'themes');
  mkdirSync(themes);
  writeFileSync(join(themes, 'Paper.css'), 'body { color: black; }');
  writeFileSync(join(themes, 'notes.txt'), 'x');
  writeFileSync(join(root, 'outside.css'), 'body {}');
  symlinkSync(join(root, 'outside.css'), join(themes, 'escape.css'));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe('themes', () => {
  it('lists CSS files by name', async () => {
    expect(await listThemes(themes)).toEqual([
      { id: 'escape.css', name: 'escape' },
      { id: 'Paper.css', name: 'Paper' },
    ]);
  });

  it('lists nothing when the folder is missing', async () => {
    expect(await listThemes(join(root, 'none'))).toEqual([]);
  });

  it('reads a theme', async () => {
    expect(await readTheme(themes, 'Paper.css')).toBe('body { color: black; }');
  });

  it('refuses ids that leave the folder', async () => {
    expect(isThemeId('../outside.css')).toBe(false);
    expect(isThemeId('a\\b.css')).toBe(false);
    expect(isThemeId('.hidden.css')).toBe(false);
    expect(isThemeId('theme.txt')).toBe(false);
    await expect(readTheme(themes, '../outside.css')).rejects.toThrow();
    await expect(readTheme(themes, 'escape.css')).rejects.toThrow(/outside/);
  });
});
