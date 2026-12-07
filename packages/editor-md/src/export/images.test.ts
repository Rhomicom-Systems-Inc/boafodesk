import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { inlineLocalImages, MAX_INLINE_IMAGE_BYTES, type ImageFiles } from './images';

const folder = resolve('/docs/notes');

function files(sizes: Record<string, number>): ImageFiles & { reads: string[] } {
  const reads: string[] = [];
  return {
    reads,
    size: async (path) => sizes[path] ?? null,
    read: async (path) => {
      reads.push(path);
      return Buffer.from('IMG');
    },
  };
}

function inline(html: string, fs: ImageFiles, allowed: (p: string) => boolean = () => true) {
  return inlineLocalImages(html, { folder, isAllowed: allowed, files: fs });
}

describe('inlineLocalImages', () => {
  const dataUrl = `data:image/png;base64,${Buffer.from('IMG').toString('base64')}`;

  it('embeds an allowed relative image', async () => {
    const fs = files({ [resolve(folder, 'a b.png')]: 3 });
    const out = await inline('<p><img alt="x" src="a%20b.png"></p>', fs);
    expect(out).toBe(`<p><img alt="x" src="${dataUrl}"></p>`);
  });

  it('embeds an absolute path and uses the right type', async () => {
    const path = resolve('/media/pic.JPG');
    const out = await inline(`<img src='${path}'>`, files({ [path]: 3 }));
    expect(out).toContain('data:image/jpeg;base64,');
  });

  it('refuses paths PathAccess does not allow', async () => {
    const fs = files({ [resolve(folder, 'a.png')]: 3 });
    const html = '<img src="a.png">';
    expect(await inline(html, fs, () => false)).toBe(html);
    expect(fs.reads).toEqual([]);
  });

  it('refuses a path that climbs out of the allowed folder', async () => {
    const fs = files({ [resolve('/secret/key.png')]: 3 });
    const html = '<img src="../../secret/key.png">';
    const out = await inline(html, fs, (p) => p.startsWith(folder));
    expect(out).toBe(html);
    expect(fs.reads).toEqual([]);
  });

  it('leaves other file types alone', async () => {
    const fs = files({ [resolve(folder, 'a.txt')]: 3, [resolve(folder, 'b.pdf')]: 3 });
    const html = '<img src="a.txt"><img src="b.pdf">';
    expect(await inline(html, fs)).toBe(html);
  });

  it('leaves oversized and missing images alone', async () => {
    const fs = files({ [resolve(folder, 'big.png')]: MAX_INLINE_IMAGE_BYTES + 1 });
    const html = '<img src="big.png"><img src="gone.png">';
    expect(await inline(html, fs)).toBe(html);
  });

  it('leaves data, remote and file URLs alone', async () => {
    const fs = files({});
    const html =
      '<img src="data:image/png;base64,AA"><img src="https://x.test/a.png"><img src="//x.test/a.png"><img src="file:///a.png">';
    expect(await inline(html, fs)).toBe(html);
  });

  it('ignores a greater-than sign inside an attribute', async () => {
    const fs = files({ [resolve(folder, 'a.png')]: 3 });
    const out = await inline('<img alt="a>b" src="a.png">', fs);
    expect(out).toBe(`<img alt="a>b" src="${dataUrl}">`);
  });

  it('cannot resolve relative paths without a document folder', async () => {
    const html = '<img src="a.png">';
    const out = await inlineLocalImages(html, {
      folder: null,
      isAllowed: () => true,
      files: files({}),
    });
    expect(out).toBe(html);
  });
});
