import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { HTML_PREVIEW_MAX_BYTES, IMAGE_VIEW_MAX_BYTES } from '@boafodesk/contracts';
import { PathAccessService } from '@boafodesk/files/main';
import {
  BLOCKED_PER_WINDOW,
  BLOCKED_URL_MAX,
  BLOCKED_WINDOW_MS,
  PreviewHost,
} from './preview-host';
import { PREVIEW_STYLE_MAX_BYTES, previewPolicy } from './preview-scheme';
import { PreviewTokenStore } from './preview-tokens';

interface Sent {
  windowId: number;
  channel: string;
  payload: unknown;
}

let root: string;
let project: string;
let site: string;
let downloads: string;
let access: PathAccessService;
let host: PreviewHost;
let sent: Sent[];
let clock: number;

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'kd-preview-')));
  project = join(root, 'project');
  site = join(project, 'site');
  downloads = join(root, 'downloads');
  mkdirSync(join(site, 'img'), { recursive: true });
  mkdirSync(join(site, 'fonts'));
  mkdirSync(downloads);
  mkdirSync(join(root, 'secret'));
  mkdirSync(join(root, 'userData'));
  writeFileSync(join(site, 'index.html'), '<p>hi</p>');
  writeFileSync(join(site, 'other.htm'), '<p>other</p>');
  writeFileSync(join(site, 'style.css'), 'p { color: red }');
  writeFileSync(join(site, 'img', 'pic.png'), 'png');
  writeFileSync(join(site, 'img', 'fav.ico'), 'ico');
  writeFileSync(join(site, 'fonts', 'face.woff2'), 'woff2');
  writeFileSync(join(site, 'notes.txt'), 'text');
  writeFileSync(join(site, 'script.js'), 'alert(1)');
  writeFileSync(join(site, 'data.json'), '{}');
  writeFileSync(join(project, 'above.png'), 'above');
  writeFileSync(join(downloads, 'page.html'), '<p>alone</p>');
  writeFileSync(join(downloads, 'neighbor.png'), 'neighbor');
  writeFileSync(join(downloads, 'neighbor.css'), 'p {}');
  writeFileSync(join(root, 'secret', 'photo.png'), 'secret');
  writeFileSync(join(root, 'secret', 'page.html'), '<p>secret</p>');
  writeFileSync(join(root, 'secret', 'notes.txt'), 'secret');
  symlinkSync(join(root, 'secret', 'photo.png'), join(site, 'link.png'));
  symlinkSync(join(root, 'secret'), join(site, 'linked-dir'));
  symlinkSync(join(root, 'secret', 'notes.txt'), join(site, 'fake.css'));
  symlinkSync(join(site, 'notes.txt'), join(site, 'inside-fake.png'));
  symlinkSync(join(root, 'secret', 'page.html'), join(site, 'away.html'));
  access = new PathAccessService(join(root, 'userData'));
  access.addProject(project);
  access.grant(join(downloads, 'page.html'));
  sent = [];
  clock = 0;
  host = new PreviewHost(new PreviewTokenStore(), () => clock);
  host.attach(access, (windowId, channel, payload) => sent.push({ windowId, channel, payload }));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

async function open(windowId: number, tabId: string, path: string, allowRemote = false) {
  const result = await host.open(windowId, { tabId, path, allowRemote });
  if (!result.ok) throw new Error(`Not opened: ${result.reason}`);
  return result;
}

function get(url: string, method = 'GET'): Promise<Response> {
  return host.handle({ url, method });
}

async function text(response: Response): Promise<string> {
  return new TextDecoder().decode(await response.arrayBuffer());
}

describe('viewer:preview:open', () => {
  it('gives folder scope to a file inside a project folder', async () => {
    const result = await open(1, 'tab', join(site, 'index.html'));
    expect(result.scope).toBe('folder');
    expect(result.url).toMatch(/^kd-preview:\/\/[0-9a-f]{64}\/index\.html$/);
  });

  it('gives file scope to a file granted alone', async () => {
    const result = await open(1, 'tab', join(downloads, 'page.html'));
    expect(result.scope).toBe('file');
  });

  it('gives folder scope inside a granted folder', async () => {
    const folder = join(root, 'granted');
    mkdirSync(folder);
    writeFileSync(join(folder, 'a.html'), 'a');
    access.grant(folder);
    expect((await open(1, 'tab', join(folder, 'a.html'))).scope).toBe('folder');
  });

  it('throws for a path not granted, as given or where it really is', async () => {
    await expect(open(1, 'tab', join(root, 'secret', 'page.html'))).rejects.toThrow(/not granted/);
    await expect(open(1, 'tab', join(site, 'away.html'))).rejects.toThrow(/not granted/);
    await expect(open(1, 'tab', `${site}/../../secret/page.html`)).rejects.toThrow(/not granted/);
    await expect(open(1, 'tab', 'index.html')).rejects.toThrow(/not granted/);
  });

  it('refuses other types, missing files and files over the cap', async () => {
    const not = await host.open(1, {
      tabId: 't',
      path: join(site, 'notes.txt'),
      allowRemote: false,
    });
    expect(not).toEqual({ ok: false, reason: 'not-html' });
    const missing = await host.open(1, {
      tabId: 't',
      path: join(site, 'gone.html'),
      allowRemote: false,
    });
    expect(missing).toEqual({ ok: false, reason: 'missing' });
    const big = join(site, 'big.html');
    writeFileSync(big, '');
    truncateSync(big, HTML_PREVIEW_MAX_BYTES + 1);
    const tooLarge = await host.open(1, { tabId: 't', path: big, allowRemote: false });
    expect(tooLarge).toEqual({ ok: false, reason: 'too-large' });
  });

  it('refuses an .html name that links to another type', async () => {
    symlinkSync(join(site, 'notes.txt'), join(site, 'notes.html'));
    const result = await host.open(1, {
      tabId: 't',
      path: join(site, 'notes.html'),
      allowRemote: false,
    });
    expect(result).toEqual({ ok: false, reason: 'not-html' });
  });

  it('gives file scope when the file links into a folder that is not allowed', async () => {
    const elsewhere = join(root, 'elsewhere');
    mkdirSync(elsewhere);
    writeFileSync(join(elsewhere, 'real.html'), 'r');
    writeFileSync(join(elsewhere, 'private.png'), 'p');
    access.grant(join(elsewhere, 'real.html'));
    symlinkSync(join(elsewhere, 'real.html'), join(site, 'shortcut.html'));
    const result = await open(1, 'tab', join(site, 'shortcut.html'));
    expect(result.scope).toBe('file');
    expect(result.url.endsWith('/real.html')).toBe(true);
    expect((await get(result.url)).status).toBe(200);
    expect((await get(result.url.replace('real.html', 'private.png'))).status).toBe(403);
  });

  it('throws past the per-window token limit', async () => {
    const limited = new PreviewHost(new PreviewTokenStore(1));
    limited.attach(access, () => undefined);
    const request = { tabId: 'a', path: join(site, 'index.html'), allowRemote: false };
    await limited.open(1, request);
    await expect(limited.open(1, { ...request, tabId: 'b' })).rejects.toThrow(/Too many/);
  });
});

describe('kd-preview requests', () => {
  it('serves the HTML file with the security headers and its policy', async () => {
    const { url } = await open(1, 'tab', join(site, 'index.html'));
    const token = new URL(url).host;
    const response = await get(url);
    expect(response.status).toBe(200);
    expect(await text(response)).toBe('<p>hi</p>');
    expect(response.headers.get('Content-Type')).toBe('text/html; charset=utf-8');
    expect(response.headers.get('Referrer-Policy')).toBe('no-referrer');
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(response.headers.get('Access-Control-Allow-Origin')).toBeNull();
    expect(response.headers.get('Content-Security-Policy')).toBe(
      `sandbox; default-src 'none'; img-src kd-preview://${token} data:; ` +
        `style-src kd-preview://${token} 'unsafe-inline'; font-src kd-preview://${token} data:; ` +
        "base-uri 'none'; form-action 'none'",
    );
  });

  it('adds https to images, styles and fonts only when remote content is allowed', async () => {
    const { url } = await open(1, 'tab', join(site, 'index.html'), true);
    const token = new URL(url).host;
    const policy = (await get(url)).headers.get('Content-Security-Policy');
    expect(policy).toBe(previewPolicy(token, true));
    expect(policy).toContain(`img-src kd-preview://${token} data: https:;`);
    expect(policy).toContain(`style-src kd-preview://${token} 'unsafe-inline' https:;`);
    expect(policy).toContain(`font-src kd-preview://${token} data: https:;`);
    expect(policy?.match(/https:/g)).toHaveLength(3);
    expect(policy).not.toMatch(/script-src|http:|\*/);
  });

  it('serves HTML, CSS, image and font files below the folder with their types', async () => {
    const { url } = await open(1, 'tab', join(site, 'index.html'));
    const base = url.replace(/index\.html$/, '');
    const cases: Array<[string, string]> = [
      ['style.css?v=2', 'text/css; charset=utf-8'],
      ['img/pic.png', 'image/png'],
      ['img/fav.ico', 'image/x-icon'],
      ['fonts/face.woff2', 'font/woff2'],
      ['other.htm', 'text/html; charset=utf-8'],
      ['img/../style.css', 'text/css; charset=utf-8'],
    ];
    for (const [path, type] of cases) {
      const response = await get(base + path);
      expect(response.status, path).toBe(200);
      expect(response.headers.get('Content-Type'), path).toBe(type);
      expect(response.headers.get('Content-Security-Policy'), path).toContain('sandbox');
      expect(response.headers.get('X-Content-Type-Options'), path).toBe('nosniff');
    }
  });

  it('refuses other types, even inside the folder', async () => {
    const { url } = await open(1, 'tab', join(site, 'index.html'));
    const base = url.replace(/index\.html$/, '');
    for (const path of ['notes.txt', 'script.js', 'data.json', 'img', 'inside-fake.png']) {
      const response = await get(base + path);
      expect(response.status, path).toBe(403);
      expect(response.headers.get('Content-Security-Policy'), path).toContain('sandbox');
      expect(response.headers.get('Referrer-Policy'), path).toBe('no-referrer');
    }
  });

  it('refuses traversal, encoded separators and symlinks leaving the folder', async () => {
    const { url } = await open(1, 'tab', join(site, 'index.html'));
    const token = new URL(url).host;
    const base = `kd-preview://${token}/`;
    const refused = [
      `${base}..%2fabove.png`,
      `${base}img%2f..%2f..%2fabove.png`,
      `${base}..%5cabove.png`,
      `${base}%2e%2e%5cabove.png`,
      `${base}img%00.png`,
      `${base}link.png`,
      `${base}linked-dir/photo.png`,
      `${base}fake.css`,
      `${base}away.html`,
      `${base}C:%5Cabove.png`,
      `${base}x:.png`,
      `${base}`,
      `${base}img//pic.png`,
      `${base}%E0%A4%A.png`,
    ];
    for (const target of refused) {
      expect((await get(target)).status, target).toBe(403);
    }
    // `..` the URL parser resolves itself stays inside the token's folder.
    expect((await get(`${base}../../above.png`)).status).toBe(404);
    expect((await get(`${base}%2e%2e/above.png`)).status).toBe(404);
  });

  it('serves only the file itself for a file opened alone', async () => {
    const { url } = await open(1, 'tab', join(downloads, 'page.html'));
    expect((await get(url)).status).toBe(200);
    expect((await get(url.replace('page.html', 'neighbor.png'))).status).toBe(403);
    expect((await get(url.replace('page.html', 'neighbor.css'))).status).toBe(403);
  });

  it('answers 404 for unknown, closed and malformed tokens, with a policy', async () => {
    const { url } = await open(1, 'tab', join(site, 'index.html'));
    for (const target of [
      `kd-preview://${'0'.repeat(64)}/index.html`,
      'kd-preview://short/index.html',
      'kd-file://local/index.html',
    ]) {
      const response = await get(target);
      expect(response.status, target).toBe(404);
      expect(response.headers.get('Content-Security-Policy')).toBe("sandbox; default-src 'none'");
    }
    host.close(1, 'tab');
    expect((await get(url)).status).toBe(404);
  });

  it('answers only GET', async () => {
    const { url } = await open(1, 'tab', join(site, 'index.html'));
    expect((await get(url, 'POST')).status).toBe(405);
  });

  it('answers 404 for a missing file and refuses files over their cap', async () => {
    const { url } = await open(1, 'tab', join(site, 'index.html'));
    const base = url.replace(/index\.html$/, '');
    expect((await get(`${base}gone.png`)).status).toBe(404);
    writeFileSync(join(site, 'big.css'), '');
    truncateSync(join(site, 'big.css'), PREVIEW_STYLE_MAX_BYTES + 1);
    expect((await get(`${base}big.css`)).status).toBe(403);
    writeFileSync(join(site, 'big.png'), '');
    truncateSync(join(site, 'big.png'), IMAGE_VIEW_MAX_BYTES + 1);
    expect((await get(`${base}big.png`)).status).toBe(403);
    truncateSync(join(site, 'index.html'), HTML_PREVIEW_MAX_BYTES + 1);
    expect((await get(url)).status).toBe(403);
  });

  it('stops serving when the grant goes or the file becomes a link elsewhere', async () => {
    const { url } = await open(1, 'tab', join(site, 'index.html'));
    rmSync(join(site, 'index.html'));
    symlinkSync(join(root, 'secret', 'page.html'), join(site, 'index.html'));
    expect((await get(url)).status).toBe(403);

    const other = await open(1, 'other', join(site, 'other.htm'));
    access.removeProject(project);
    expect((await get(other.url)).status).toBe(403);
    expect((await get(other.url.replace('other.htm', 'style.css'))).status).toBe(403);
  });

  it('answers 503 before the module has attached the grants', async () => {
    const store = new PreviewTokenStore();
    const bare = new PreviewHost(store);
    const entry = store.issue(1, 'tab', {
      path: join(site, 'index.html'),
      file: join(site, 'index.html'),
      name: 'index.html',
      folder: site,
      allowRemote: false,
    });
    expect((await bare.handle({ url: entry.url, method: 'GET' })).status).toBe(503);
    await expect(
      bare.open(1, { tabId: 'x', path: join(site, 'index.html'), allowRemote: false }),
    ).rejects.toThrow(/not registered/);
  });
});

describe('frame navigation rule', () => {
  it('allows only the URL issued to that window', async () => {
    const { url } = await open(1, 'tab', join(site, 'index.html'));
    const token = new URL(url).host;
    expect(host.allowsFrameNavigation(1, url)).toBe(true);
    expect(host.allowsFrameNavigation(1, `${url}#section`)).toBe(true);

    const refused = [
      [2, url],
      [1, `${url}?x=1`],
      [1, url.replace('index.html', 'other.htm')],
      [1, url.replace('index.html', 'style.css')],
      [1, `kd-preview://${token}/`],
      [1, `kd-preview://${'0'.repeat(64)}/index.html`],
      [1, `https://${token}/index.html`],
      [1, 'https://example.com/'],
      [1, 'about:blank'],
      [1, 'not a url'],
    ] as const;
    for (const [windowId, target] of refused) {
      expect(host.allowsFrameNavigation(windowId, target), `${windowId} ${target}`).toBe(false);
    }
  });

  it('refuses a URL once its tab closed, its window closed, or the tab asked again', async () => {
    const first = await open(1, 'tab', join(site, 'index.html'));
    const second = await open(1, 'tab', join(site, 'index.html'));
    expect(host.allowsFrameNavigation(1, first.url)).toBe(false);
    expect(host.allowsFrameNavigation(1, second.url)).toBe(true);
    host.close(1, 'tab');
    expect(host.allowsFrameNavigation(1, second.url)).toBe(false);

    const third = await open(1, 'tab', join(site, 'index.html'));
    host.forgetWindow(1);
    expect(host.allowsFrameNavigation(1, third.url)).toBe(false);
  });
});

describe('blocked links', () => {
  it('tells only the window that owns the token of the frame', async () => {
    const { url } = await open(1, 'tab', join(site, 'index.html'));
    host.reportBlocked(2, url, 'https://example.com/');
    host.reportBlocked(1, 'about:blank', 'https://example.com/');
    host.reportBlocked(1, `kd-preview://${'0'.repeat(64)}/index.html`, 'https://example.com/');
    expect(sent).toEqual([]);
    host.reportBlocked(1, url, 'https://example.com/');
    expect(sent).toEqual([
      {
        windowId: 1,
        channel: 'viewer:preview:blocked',
        payload: { tabId: 'tab', url: 'https://example.com/' },
      },
    ]);
  });

  it('drops URLs over the length limit', async () => {
    const { url } = await open(1, 'tab', join(site, 'index.html'));
    const long = `https://example.com/${'a'.repeat(BLOCKED_URL_MAX)}`;
    host.reportBlocked(1, url, long);
    expect(sent).toEqual([]);
  });

  it('rate limits per tab, so a page cannot flood the window', async () => {
    const a = await open(1, 'a', join(site, 'index.html'));
    const b = await open(1, 'b', join(site, 'index.html'));
    for (let i = 0; i < 50; i++) host.reportBlocked(1, a.url, `https://example.com/${i}`);
    expect(sent).toHaveLength(BLOCKED_PER_WINDOW);
    host.reportBlocked(1, b.url, 'https://example.com/b');
    expect(sent).toHaveLength(BLOCKED_PER_WINDOW + 1);

    clock += BLOCKED_WINDOW_MS;
    host.reportBlocked(1, a.url, 'https://example.com/later');
    expect(sent).toHaveLength(BLOCKED_PER_WINDOW + 2);
  });

  it('sends nothing before the module has attached', async () => {
    const store = new PreviewTokenStore();
    const bare = new PreviewHost(store);
    const entry = store.issue(1, 'tab', {
      path: join(site, 'index.html'),
      file: join(site, 'index.html'),
      name: 'index.html',
      folder: site,
      allowRemote: false,
    });
    expect(() => bare.reportBlocked(1, entry.url, 'https://example.com/')).not.toThrow();
  });
});
