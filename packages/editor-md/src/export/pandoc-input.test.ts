import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { ImageFiles } from './images';
import { preparePandocMarkdown, stripFrontMatter } from './pandoc-input';

const folder = resolve('/docs/notes');
const dataUrl = `data:image/png;base64,${Buffer.from('IMG').toString('base64')}`;

const files: ImageFiles = {
  size: async () => 3,
  read: async () => Buffer.from('IMG'),
};

function prepare(markdown: string, allowed: (path: string) => boolean = () => true) {
  return preparePandocMarkdown(markdown, { folder, isAllowed: allowed, files });
}

describe('stripFrontMatter', () => {
  it('drops a leading block, including cover image and css keys', () => {
    const text = '---\ntitle: T\nepub-cover-image: /etc/passwd\ncss: /x.css\n---\n# Body\n';
    expect(stripFrontMatter(text)).toBe('# Body\n');
  });

  it('accepts a closing line of three dots', () => {
    expect(stripFrontMatter('---\na: b\n...\ntext')).toBe('text');
  });

  it('leaves a document alone when the block is not at the start or never closes', () => {
    expect(stripFrontMatter('text\n---\na: b\n---\n')).toBe('text\n---\na: b\n---\n');
    expect(stripFrontMatter('---\nno end')).toBe('---\nno end');
  });
});

describe('preparePandocMarkdown', () => {
  it('embeds an allowed relative image as a data URL', async () => {
    expect(await prepare('![a *pic*](pic.png)')).toBe(`![a pic](${dataUrl})`);
  });

  it('replaces a disallowed local image with its alt text', async () => {
    const out = await prepare('![secret](/etc/shadow.png) and ![x](a.png)', (p) =>
      p.endsWith('a.png'),
    );
    expect(out).toBe(`secret and ![x](${dataUrl})`);
  });

  it('replaces remote and file images with their alt text', async () => {
    const out = await prepare(
      '![one](https://x.test/a.png) ![two](//x.test/b.png) ![three](file:///etc/hosts.png)',
    );
    expect(out).toBe('one two three');
  });

  it('handles reference-style images', async () => {
    const out = await prepare('![ref][r] ![gone][g]\n\n[r]: pic.png\n[g]: https://x.test/a.png\n');
    expect(out.startsWith(`![ref](${dataUrl}) gone`)).toBe(true);
  });

  it('escapes alt text so it cannot add Markdown', async () => {
    const out = await prepare('![a](https://x.test/a.png) ![<b>](https://x.test/b.png)');
    expect(out).toBe('a \\<b\\>');
  });

  it('does not touch images inside code', async () => {
    const text = '```\n![a](https://x.test/a.png)\n```\n\n`![b](c.png)`';
    expect(await prepare(text)).toBe(text);
  });

  it('removes front matter before rewriting', async () => {
    const out = await prepare('---\ncss: x.css\n---\n![a](https://x.test/a.png)');
    expect(out).toBe('a');
  });
});
