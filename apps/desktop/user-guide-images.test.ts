import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const docsDir = resolve(dirname(fileURLToPath(import.meta.url)), '../../docs');
const imageDir = resolve(docsDir, 'images/user-guide');
const guide = readFileSync(resolve(docsDir, 'user-guide.md'), 'utf8');
const referenced = [...guide.matchAll(/(?:src|srcset)="(images\/user-guide\/[^"]+)"/g)].map(
  (match) => match[1],
);

describe('user guide screenshots', () => {
  it('references images', () => {
    expect(referenced.length).toBeGreaterThan(0);
  });

  it('references only images that exist', () => {
    const missing = referenced.filter((path) => !existsSync(resolve(docsDir, path)));
    expect(missing).toEqual([]);
  });

  it('references every image in docs/images/user-guide', () => {
    const unused = readdirSync(imageDir)
      .map((name) => `images/user-guide/${name}`)
      .filter((path) => !referenced.includes(path));
    expect(unused).toEqual([]);
  });

  it('pairs every light image with a dark one', () => {
    const light = referenced.filter((path) => path.endsWith('-light.png'));
    const dark = referenced.filter((path) => path.endsWith('-dark.png'));
    expect(dark.map((path) => path.replace(/-dark\.png$/, ''))).toEqual(
      light.map((path) => path.replace(/-light\.png$/, '')),
    );
  });
});
