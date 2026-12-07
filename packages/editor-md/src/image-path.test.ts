import { describe, expect, it } from 'vitest';
import {
  altFromFileName,
  dirname,
  isInside,
  pastedImageName,
  relativePath,
  remoteImagesAllowed,
  resolveImageSource,
  resolvePath,
} from './image-path';

describe('resolveImageSource', () => {
  it('resolves relative paths against the document folder', () => {
    expect(resolveImageSource('img/a%20b.png', '/docs/notes/n.md')).toEqual({
      kind: 'local',
      path: '/docs/notes/img/a b.png',
      url: 'kd-file://local/docs/notes/img/a%20b.png',
    });
    expect(resolveImageSource('../x.png?v=1#top', '/docs/notes/n.md')).toMatchObject({
      path: '/docs/x.png',
    });
  });

  it('resolves Windows paths', () => {
    expect(resolveImageSource('img\\a.png', 'C:\\docs\\n.md')).toMatchObject({
      kind: 'local',
      path: 'C:/docs/img/a.png',
    });
    expect(resolveImageSource('D:\\pics\\b.png', null)).toMatchObject({
      kind: 'local',
      path: 'D:/pics/b.png',
    });
  });

  it('shows only absolute images for untitled documents', () => {
    expect(resolveImageSource('a.png', null)).toEqual({ kind: 'unavailable', reason: 'untitled' });
    expect(resolveImageSource('/abs/a.png', null)).toMatchObject({
      kind: 'local',
      path: '/abs/a.png',
    });
  });

  it('sorts out remote, data and blocked schemes', () => {
    expect(resolveImageSource('https://x.test/a.png', null)).toEqual({
      kind: 'remote',
      url: 'https://x.test/a.png',
    });
    expect(resolveImageSource('//x.test/a.png', null)).toEqual({
      kind: 'remote',
      url: 'https://x.test/a.png',
    });
    expect(resolveImageSource('data:image/png;base64,AA', null).kind).toBe('data');
    expect(resolveImageSource('javascript:alert(1)', '/d/n.md')).toEqual({
      kind: 'unavailable',
      reason: 'scheme',
    });
    expect(resolveImageSource('data:text/html,x', '/d/n.md')).toEqual({
      kind: 'unavailable',
      reason: 'scheme',
    });
    expect(resolveImageSource('  ', '/d/n.md')).toEqual({ kind: 'unavailable', reason: 'empty' });
  });

  it('reads file URLs', () => {
    expect(resolveImageSource('file:///home/u/a.png', null)).toMatchObject({
      kind: 'local',
      path: '/home/u/a.png',
    });
  });
});

describe('path helpers', () => {
  it('finds folders', () => {
    expect(dirname('/a/b.md')).toBe('/a');
    expect(dirname('/b.md')).toBe('/');
    expect(dirname('C:\\b.md')).toBe('C:\\');
    expect(dirname('C:\\a\\b.md')).toBe('C:\\a');
  });

  it('resolves dot segments', () => {
    expect(resolvePath('/a/b', '../c/./d.png')).toBe('/a/c/d.png');
    expect(resolvePath('//server/share/x', '../y.png')).toBe('//server/share/y.png');
  });

  it('checks containment by whole segments', () => {
    expect(isInside('/a/b/c.md', '/a/b')).toBe(true);
    expect(isInside('/a/bc/c.md', '/a/b')).toBe(false);
    expect(isInside('C:\\Docs\\x.md', 'c:/docs')).toBe(true);
  });

  it('allows remote images for listed files and folders only', () => {
    expect(remoteImagesAllowed(['/a'], '/a/b.md')).toBe(true);
    expect(remoteImagesAllowed(['/a/b.md'], '/a/b.md')).toBe(true);
    expect(remoteImagesAllowed(['/a/c.md'], '/a/b.md')).toBe(false);
    expect(remoteImagesAllowed(['/a'], null)).toBe(false);
  });

  it('writes relative links with forward slashes', () => {
    expect(relativePath('C:\\docs', 'C:\\docs\\img\\a.png')).toBe('img/a.png');
    expect(relativePath('/docs/', '/docs/a.png')).toBe('a.png');
  });

  it('names pasted images by time and type', () => {
    expect(pastedImageName('image/jpeg', new Date('2026-03-04T05:06:07.890Z'))).toBe(
      'image-20260304-050607.jpg',
    );
    expect(pastedImageName('image/unknown', new Date('2026-03-04T05:06:07Z'))).toMatch(/\.png$/);
  });

  it('takes alt text from the file name', () => {
    expect(altFromFileName('C:\\x\\my photo.final.png')).toBe('my photo.final');
  });
});
