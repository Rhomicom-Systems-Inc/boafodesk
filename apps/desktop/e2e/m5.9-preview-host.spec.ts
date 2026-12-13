import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  _electron as electron,
  expect,
  test,
  type ElectronApplication,
  type Frame,
  type Page,
} from '@playwright/test';
import { appDir } from './fixtures';

/**
 * M5.9 preview host: what the `kd-preview:` scheme and main's frame rule do
 * in a real window, which unit tests cannot show. The test asks for a token
 * over IPC and inserts the sandboxed iframe itself, so it does not depend on
 * the preview tab. Run `pnpm build` first.
 */

interface PreviewWindow {
  boafodesk: {
    invoke(channel: string, request?: unknown): Promise<unknown>;
    on(channel: string, listener: (payload: unknown) => void): () => void;
  };
  blockedOffers?: unknown[];
  missedClick?: boolean;
}

interface OpenResult {
  ok: boolean;
  url: string;
  scope: 'folder' | 'file';
}

// A 2x2 red PNG.
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEklEQVR4nGP4z8DAwMDAwMDAAAANHQEDasKb6QAAAABJRU5ErkJggg==',
  'base64',
);
const FONT = resolve(
  appDir,
  '../../node_modules/pdfjs-dist/standard_fonts/LiberationSans-Bold.ttf',
);

let root: string;
let userData: string;
let site: string;
let alone: string;

function writeFixtures(): void {
  site = join(root, 'project', 'site');
  alone = join(root, 'downloads');
  mkdirSync(join(site, 'img'), { recursive: true });
  mkdirSync(alone);
  writeFileSync(join(root, 'project', 'outside.png'), PNG);
  writeFileSync(join(site, 'img', 'pic.png'), PNG);
  copyFileSync(FONT, join(site, 'face.ttf'));
  writeFileSync(
    join(site, 'style.css'),
    `@font-face { font-family: PreviewFace; src: url(face.ttf); }
     body { color: rgb(1, 2, 3); font-family: PreviewFace, monospace; }`,
  );
  writeFileSync(
    join(site, 'index.html'),
    `<!doctype html><html><head><title>static</title>
     <link rel="stylesheet" href="style.css">
     <script>document.title = 'script ran';</script>
     </head><body>
     <p id="text">Preview text</p>
     <img id="pic" src="img/pic.png">
     <img id="out" src="../outside.png">
     <img id="handler" src="missing.png" onerror="document.title = 'handler ran'">
     <a id="web" href="https://example.invalid/page">web</a>
     <a id="mail" href="mailto:someone@example.invalid">mail</a>
     <a id="sibling" href="other.html">sibling</a>
     </body></html>`,
  );
  writeFileSync(join(site, 'other.html'), '<!doctype html><p>other</p>');
  writeFileSync(
    join(site, 'refresh.html'),
    '<!doctype html><meta http-equiv="refresh" content="0; url=https://example.invalid/"><p>r</p>',
  );
  writeFileSync(join(alone, 'neighbor.png'), PNG);
  writeFileSync(join(alone, 'neighbor.css'), 'body { color: rgb(1, 2, 3); }');
  writeFileSync(
    join(alone, 'page.html'),
    `<!doctype html><link rel="stylesheet" href="neighbor.css">
     <body><img id="pic" src="neighbor.png"></body>`,
  );

  // The project folder gives folder scope. The lone file is granted as Open file grants it.
  const project = realpathSync.native(join(root, 'project'));
  const page = realpathSync.native(join(alone, 'page.html'));
  writeFileSync(
    join(userData, 'projects.json'),
    JSON.stringify({ version: 2, folders: [{ path: project, real: project }] }),
  );
  writeFileSync(
    join(userData, 'grants.json'),
    JSON.stringify({ version: 2, grants: [{ path: page, real: page }] }),
  );
}

test.beforeEach(() => {
  root = realpathSync.native(mkdtempSync(join(tmpdir(), 'boafodesk-preview-')));
  userData = join(root, 'user-data');
  mkdirSync(userData);
  writeFixtures();
});

test.afterEach(() => {
  rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

async function launch(): Promise<{ app: ElectronApplication; page: Page }> {
  const app = await electron.launch({ args: ['.', `--user-data-dir=${userData}`], cwd: appDir });
  const page = await app.firstWindow();
  await page.waitForLoadState('domcontentloaded');
  await page.waitForFunction(() => 'boafodesk' in window);
  // Collects blocked-link offers for this window.
  await page.evaluate(() => {
    const win = window as unknown as PreviewWindow;
    win.blockedOffers = [];
    win.boafodesk.on('viewer:preview:blocked', (payload) => win.blockedOffers?.push(payload));
  });
  return { app, page };
}

function openPreview(page: Page, tabId: string, path: string): Promise<OpenResult> {
  return page.evaluate(
    ([id, file]) =>
      (window as unknown as PreviewWindow).boafodesk.invoke('viewer:preview:open', {
        tabId: id,
        path: file,
        allowRemote: false,
      }) as Promise<OpenResult>,
    [tabId, path] as const,
  );
}

/**
 * Inserts an empty-sandbox iframe showing `url` and returns its frame once loaded.
 * The frame is fixed on top of the window, so a click in it needs no scroll.
 */
async function insertFrame(page: Page, id: string, url: string): Promise<Frame> {
  await page.evaluate(
    ([frameId, src]) => {
      const frame = document.createElement('iframe');
      frame.id = frameId;
      frame.setAttribute('sandbox', '');
      frame.style.cssText = 'position: fixed; top: 0; left: 0; z-index: 2147483647';
      frame.src = src;
      document.body.append(frame);
    },
    [id, url] as const,
  );
  const handle = await page.waitForSelector(`#${id}`, { state: 'attached' });
  const frame = await handle.contentFrame();
  if (!frame) throw new Error('No frame');
  await frame.waitForLoadState('load');
  return frame;
}

/** Points an inserted frame at `url` again, as the tab does on reload. */
async function reload(page: Page, id: string, url: string): Promise<void> {
  await page.evaluate(
    ([frameId, src]) => {
      (document.getElementById(frameId) as HTMLIFrameElement).src = src;
    },
    [id, url] as const,
  );
}

function offers(page: Page): Promise<unknown[]> {
  return page.evaluate(() => (window as unknown as PreviewWindow).blockedOffers ?? []);
}

/**
 * Clicks `selector` in a preview frame. The frame runs in its own process, and
 * for a moment after it loads the window can still send mouse input to the
 * iframe element in the app's page, so the link never sees the click. The page
 * cannot see clicks that reach the frame, so a click it sees on an iframe
 * missed, and is tried again.
 */
async function clickInFrame(page: Page, frame: Frame, selector: string): Promise<void> {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    await page.evaluate(() => {
      const win = window as unknown as PreviewWindow;
      win.missedClick = false;
      window.addEventListener(
        'click',
        (event) => {
          if (event.target instanceof HTMLIFrameElement) win.missedClick = true;
        },
        { capture: true, once: true },
      );
    });
    await frame.click(selector);
    if (!(await page.evaluate(() => (window as unknown as PreviewWindow).missedClick))) return;
    await page.waitForTimeout(250);
  }
  throw new Error(`Every click on ${selector} landed on the iframe, not in the frame`);
}

test('serves a folder-scope page with its CSS, images and font, and runs no script', async () => {
  const { app, page } = await launch();
  try {
    const opened = await openPreview(page, 'tab-a', join(site, 'index.html'));
    expect(opened).toMatchObject({ ok: true, scope: 'folder' });
    expect(opened.url).toMatch(/^kd-preview:\/\/[0-9a-f]{64}\/index\.html$/);

    const frame = await insertFrame(page, 'preview-a', opened.url);
    expect(frame.url()).toBe(opened.url);

    await expect
      .poll(() => frame.evaluate(() => getComputedStyle(document.body).color))
      .toBe('rgb(1, 2, 3)');
    const images = await frame.evaluate(() => ({
      pic: (document.getElementById('pic') as HTMLImageElement).naturalWidth,
      out: (document.getElementById('out') as HTMLImageElement).naturalWidth,
    }));
    expect(images).toEqual({ pic: 2, out: 0 });
    await expect
      .poll(() =>
        frame.evaluate(async () => {
          await document.fonts.ready;
          return [...document.fonts].map((face) => `${face.family}:${face.status}`);
        }),
      )
      .toEqual(['PreviewFace:loaded']);

    // Neither the inline script nor the event handler ran.
    expect(await frame.evaluate(() => document.title)).toBe('static');
  } finally {
    await app.close();
  }
});

test('a file opened alone loads none of its neighbors', async () => {
  const { app, page } = await launch();
  try {
    const opened = await openPreview(page, 'tab-b', join(alone, 'page.html'));
    expect(opened).toMatchObject({ ok: true, scope: 'file' });
    const frame = await insertFrame(page, 'preview-b', opened.url);
    expect(frame.url()).toBe(opened.url);
    const loaded = await frame.evaluate(() => ({
      color: getComputedStyle(document.body).color,
      pic: (document.getElementById('pic') as HTMLImageElement).naturalWidth,
    }));
    expect(loaded.pic).toBe(0);
    expect(loaded.color).not.toBe('rgb(1, 2, 3)');
  } finally {
    await app.close();
  }
});

test('frames navigate only to an issued URL, and web links are offered, not opened', async () => {
  const { app, page } = await launch();
  try {
    const opened = await openPreview(page, 'tab-c', join(site, 'index.html'));
    const frame = await insertFrame(page, 'preview-c', opened.url);

    // A link to a web page never loads and is offered to the tab once. The
    // window's frame-src stops it, so the frame shows an error page until the
    // tab loads its issued URL again, which main allows.
    await clickInFrame(page, frame, '#web');
    await expect
      .poll(() => offers(page))
      .toEqual([{ tabId: 'tab-c', url: 'https://example.invalid/page' }]);
    await expect.poll(() => frame.url()).not.toMatch(/^https?:/);
    await reload(page, 'preview-c', opened.url);
    await expect.poll(() => frame.url()).toBe(opened.url);

    await clickInFrame(page, frame, '#mail');
    await expect.poll(() => offers(page)).toHaveLength(2);
    expect((await offers(page))[1]).toEqual({
      tabId: 'tab-c',
      url: 'mailto:someone@example.invalid',
    });
    await reload(page, 'preview-c', opened.url);
    await expect.poll(() => frame.url()).toBe(opened.url);

    // A link to another page of the folder is not an issued URL either.
    await clickInFrame(page, frame, '#sibling');
    await page.waitForTimeout(500);
    expect(frame.url()).toBe(opened.url);
    expect(await frame.evaluate(() => document.getElementById('web') !== null)).toBe(true);

    // A meta refresh to https goes nowhere: the sandbox stops it, and main would too.
    const refresh = await openPreview(page, 'tab-d', join(site, 'refresh.html'));
    const refreshing = await insertFrame(page, 'preview-d', refresh.url);
    await page.waitForTimeout(1000);
    expect(refreshing.url()).toBe(refresh.url);

    // A made-up token, and a URL whose tab closed, never load.
    await page.evaluate(() =>
      (window as unknown as PreviewWindow).boafodesk.invoke('viewer:preview:close', {
        tabId: 'tab-c',
      }),
    );
    for (const [id, src] of [
      ['stray-a', `kd-preview://${'0'.repeat(64)}/index.html`],
      ['stray-b', opened.url],
    ] as const) {
      await page.evaluate(
        ([frameId, url]) => {
          const el = document.createElement('iframe');
          el.id = frameId;
          el.setAttribute('sandbox', '');
          el.src = url;
          document.body.append(el);
        },
        [id, src] as const,
      );
      await page.waitForTimeout(500);
      const stray = await (await page.$(`#${id}`))?.contentFrame();
      expect(stray?.url()).not.toBe(src);
    }

    // The top window never left the app.
    expect(page.url()).toMatch(/^file:/);
  } finally {
    await app.close();
  }
});
