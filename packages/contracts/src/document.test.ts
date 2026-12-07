import { describe, expect, it } from 'vitest';
import { localFileUrl, pathFromLocalFileUrl } from './document';

describe('local file URLs', () => {
  it('round-trips POSIX paths with special characters', () => {
    const path = '/Users/a b/notes #1/pic?.png';
    const url = localFileUrl(path);
    expect(url).toBe('kd-file://local/Users/a%20b/notes%20%231/pic%3F.png');
    expect(pathFromLocalFileUrl(url)).toBe(path);
  });

  it('round-trips Windows drive paths with forward slashes', () => {
    const url = localFileUrl('C:\\docs\\img.png');
    expect(url).toBe('kd-file://local/C%3A/docs/img.png');
    expect(pathFromLocalFileUrl(url)).toBe('C:/docs/img.png');
  });

  it('rejects other URLs and bad escapes', () => {
    expect(pathFromLocalFileUrl('https://example.com/a.png')).toBeNull();
    expect(pathFromLocalFileUrl('kd-file://local/%E0%A4%A')).toBeNull();
  });
});
