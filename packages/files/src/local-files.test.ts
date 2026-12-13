import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { localFileUrl } from '@boafodesk/contracts';
import { serveLocalFile, SVG_CSP } from './local-files';
import { PathAccessService } from './paths';

let root: string;
let project: string;
let access: PathAccessService;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'kd-local-'));
  project = join(root, 'my project');
  mkdirSync(project);
  mkdirSync(join(root, 'secret'));
  mkdirSync(join(root, 'userData'));
  writeFileSync(join(project, 'pic #1.png'), Buffer.from([0x89, 0x50]));
  writeFileSync(join(project, 'logo.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>');
  writeFileSync(join(project, 'favicon.ico'), Buffer.from([0, 0, 1, 0]));
  writeFileSync(join(project, 'notes.md'), '# hi');
  writeFileSync(join(root, 'secret', 'photo.png'), 'p');
  symlinkSync(join(root, 'secret', 'photo.png'), join(project, 'link.png'));
  access = new PathAccessService(join(root, 'userData'));
  access.addProject(project);
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe('serveLocalFile', () => {
  it('serves an allowed image with its type and nosniff', async () => {
    const response = await serveLocalFile(localFileUrl(join(project, 'pic #1.png')), access);
    expect(response.status).toBe(200);
    expect(response.headers.get('Content-Type')).toBe('image/png');
    expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(response.headers.get('Content-Security-Policy')).toBeNull();
    expect([...new Uint8Array(await response.arrayBuffer())]).toEqual([0x89, 0x50]);
  });

  it('serves an icon file as an image', async () => {
    const response = await serveLocalFile(localFileUrl(join(project, 'favicon.ico')), access);
    expect(response.status).toBe(200);
    expect(response.headers.get('Content-Type')).toBe('image/x-icon');
  });

  it('serves SVG inside a sandbox policy', async () => {
    const response = await serveLocalFile(localFileUrl(join(project, 'logo.svg')), access);
    expect(response.status).toBe(200);
    expect(response.headers.get('Content-Type')).toBe('image/svg+xml');
    expect(response.headers.get('Content-Security-Policy')).toBe(SVG_CSP);
  });

  it('refuses files that are not images', async () => {
    const response = await serveLocalFile(localFileUrl(join(project, 'notes.md')), access);
    expect(response.status).toBe(403);
  });

  it('refuses images outside the grants, also through .. and symlinks', async () => {
    const direct = await serveLocalFile(localFileUrl(join(root, 'secret', 'photo.png')), access);
    expect(direct.status).toBe(403);
    const dotted = await serveLocalFile(localFileUrl(`${project}/../secret/photo.png`), access);
    expect(dotted.status).toBe(403);
    const linked = await serveLocalFile(localFileUrl(join(project, 'link.png')), access);
    expect(linked.status).toBe(403);
  });

  it('answers 404 for a missing image and for other URLs', async () => {
    expect((await serveLocalFile(localFileUrl(join(project, 'none.png')), access)).status).toBe(
      404,
    );
    expect((await serveLocalFile('kd-file://other/x.png', access)).status).toBe(404);
  });

  it('refuses a network share without touching it', async () => {
    const realpath = vi.fn((p: string) => p);
    const windows = new PathAccessService(join(root, 'userData'), {
      rules: { platform: 'win32', realpath },
    });
    windows.addProject('C:\\work');
    realpath.mockClear();
    const url = localFileUrl('\\\\attacker\\share\\a.png');
    expect((await serveLocalFile(url, windows)).status).toBe(403);
    expect(realpath).not.toHaveBeenCalled();
  });
});
