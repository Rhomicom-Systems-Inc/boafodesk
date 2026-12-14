import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  _electron as electron,
  expect,
  test,
  type ElectronApplication,
  type Page,
} from '@playwright/test';
import {
  reply,
  selfSignedCertificate,
  startHttpServer,
  startHttpsServer,
  type MockServer,
} from './api-mock-server';
import { appDir } from './fixtures';

/**
 * M5.9 checks for the HTML preview: hostile pages run no script, reach no
 * network and cannot move the window, and the preview follows saves. Run
 * `pnpm build` first. The preview scheme and the image viewer come from the
 * main-side streams of M5.9, so this spec needs them in the build.
 */

const mod = process.platform === 'darwin' ? 'Meta' : 'Control';

let dir: string;
let remote: MockServer;

test.beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'boafodesk-preview-'));
  remote = await startHttpServer((_request, response) => reply(response, 200, 'remote'));
});

test.afterEach(async () => {
  await remote.close();
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

function launch(files: string[] = []): Promise<ElectronApplication> {
  return electron.launch({
    args: ['.', `--user-data-dir=${join(dir, 'user')}`, ...files],
    cwd: appDir,
  });
}

/** Counts every call to shell.openExternal in main, so a page that opens a browser is caught. */
async function countExternalOpens(app: ElectronApplication): Promise<void> {
  await app.evaluate(({ shell }) => {
    const holder = globalThis as unknown as { __opened: string[] };
    holder.__opened = [];
    shell.openExternal = ((url: string) => {
      holder.__opened.push(url);
      return Promise.resolve();
    }) as typeof shell.openExternal;
  });
}

async function externalOpens(app: ElectronApplication): Promise<string[]> {
  return app.evaluate(() => (globalThis as unknown as { __opened: string[] }).__opened);
}

async function answerOpenDialog(app: ElectronApplication, paths: string[]): Promise<void> {
  await app.evaluate(({ dialog }, picked) => {
    dialog.showOpenDialog = (() =>
      Promise.resolve({ canceled: false, filePaths: picked })) as typeof dialog.showOpenDialog;
  }, paths);
}

async function readyWindow(app: ElectronApplication): Promise<Page> {
  const page = await app.firstWindow();
  await expect(page.getByRole('button', { name: /^Open file/ }).first()).toBeVisible();
  return page;
}

/** Opens the file in the code editor (the default for HTML) and presses Preview. */
async function openPreview(page: Page, name: string): Promise<void> {
  await expect(page.getByRole('tab', { name: new RegExp(`^${name}`) })).toBeVisible();
  await page.getByRole('button', { name: 'Preview', exact: true }).click();
  await expect(page.locator('[data-tab-kind="html-preview"]:visible iframe')).toBeVisible();
}

function previewFrame(page: Page) {
  return page.locator('[data-tab-kind="html-preview"]:visible').frameLocator('iframe');
}

const HOSTILE = (origin: string): string => `<!doctype html>
<html>
<head>
<title>Hostile</title>
<meta http-equiv="refresh" content="0;url=${origin}/meta-refresh">
<base href="${origin}/base/">
<link rel="stylesheet" href="${origin}/linked.css">
<style>@import url("${origin}/imported.css");</style>
<script>document.title = 'script ran'; fetch('${origin}/script-fetch');</script>
</head>
<body onload="fetch('${origin}/onload')">
<h1 id="marker">Hostile page</h1>
<img src="${origin}/pixel.png" onerror="fetch('${origin}/onerror')">
<object data="${origin}/object"></object>
<embed src="${origin}/embed">
<form action="${origin}/form" method="post"><button id="submit">Send</button></form>
<a id="js" href="javascript:fetch('${origin}/js-link')">js</a>
<a id="blank" target="_blank" href="${origin}/blank">blank</a>
<a id="top" target="_top" href="${origin}/top">top</a>
<a id="up" href="../secret.txt">up</a>
</body>
</html>
`;

test('a hostile page runs no script and reaches no network while remote content is blocked', async () => {
  const page0 = join(dir, 'site', 'hostile.html');
  mkdirSync(join(dir, 'site'));
  writeFileSync(page0, HOSTILE(remote.origin));
  writeFileSync(join(dir, 'secret.txt'), 'secret');

  const app = await launch([page0]);
  try {
    await countExternalOpens(app);
    const page = await readyWindow(app);
    await openPreview(page, 'hostile.html');
    const frame = previewFrame(page);
    await expect(frame.locator('#marker')).toBeVisible();

    // Links and forms inside the page do nothing to the window.
    for (const id of ['js', 'blank', 'top', 'up']) {
      await frame.locator(`#${id}`).click({ noWaitAfter: true });
    }
    await frame.locator('#submit').click({ noWaitAfter: true });
    await page.waitForTimeout(1000);

    await expect(frame.locator('#marker')).toBeVisible();
    await expect(page.getByRole('button', { name: /^Open file/ }).first()).toBeVisible();
    expect(await page.title()).not.toBe('script ran');
    expect(remote.requests.map((request) => request.url)).toEqual([]);
    expect(await externalOpens(app)).toEqual([]);
  } finally {
    await app.close();
  }
});

test('a file opened alone loads no neighbors, and a file in a project folder loads its own', async () => {
  const site = join(dir, 'site');
  mkdirSync(site);
  writeFileSync(
    join(site, 'index.html'),
    '<link rel="stylesheet" href="style.css"><h1 id="heading">Hello</h1>',
  );
  writeFileSync(join(site, 'style.css'), '#heading { color: rgb(255, 0, 0); }');

  const app = await launch([join(site, 'index.html')]);
  try {
    const page = await readyWindow(app);
    await openPreview(page, 'index.html');
    const alone = previewFrame(page).locator('#heading');
    await expect(alone).toBeVisible();
    await expect(alone).not.toHaveCSS('color', 'rgb(255, 0, 0)');

    await answerOpenDialog(app, [site]);
    await page.getByRole('button', { name: 'Add folder', exact: true }).click();
    // A save makes the preview ask again, and the folder now gives it the style sheet.
    writeFileSync(
      join(site, 'index.html'),
      '<link rel="stylesheet" href="style.css"><h1 id="heading">Hello again</h1>',
    );
    await expect(previewFrame(page).locator('#heading')).toHaveText('Hello again');
    await expect(previewFrame(page).locator('#heading')).toHaveCSS('color', 'rgb(255, 0, 0)');
  } finally {
    await app.close();
  }
});

test('the preview follows a save within a second and shows the deleted file message', async () => {
  const file = join(dir, 'live.html');
  writeFileSync(file, '<h1 id="heading">First</h1>');

  const app = await launch([file]);
  try {
    const page = await readyWindow(app);
    await openPreview(page, 'live.html');
    await expect(previewFrame(page).locator('#heading')).toHaveText('First');

    writeFileSync(file, '<h1 id="heading">Second</h1>');
    await expect(previewFrame(page).locator('#heading')).toHaveText('Second', { timeout: 1000 });

    rmSync(file);
    await expect(
      page.locator('[data-tab-kind="html-preview"]:visible .kd-preview-message'),
    ).toBeVisible();
  } finally {
    await app.close();
  }
});

test('allowing remote content loads https images without a referrer', async () => {
  // Allowing adds https: only, so this test needs an https server the app trusts.
  const secure = await startHttpsServer(
    (_request, response) => reply(response, 200, 'remote'),
    selfSignedCertificate(dir),
  );
  const file = join(dir, 'remote.html');
  writeFileSync(file, `<img src="${secure.origin}/pixel.png">`);

  const app = await launch([file]);
  try {
    await app.evaluate(({ app: electronApp }) => {
      electronApp.on('certificate-error', (event, _contents, url, _error, _cert, callback) => {
        if (!url.startsWith('https://127.0.0.1:')) return;
        event.preventDefault();
        callback(true);
      });
    });
    await countExternalOpens(app);
    const page = await readyWindow(app);
    await openPreview(page, 'remote.html');
    await page.waitForTimeout(500);
    expect(secure.requests).toEqual([]);

    await page.getByRole('button', { name: 'Allow remote content', exact: true }).click();
    await expect.poll(() => secure.requests.some((r) => r.url === '/pixel.png')).toBe(true);
    // The choice is saved, so main must know the setting.
    await expect
      .poll(() =>
        page.evaluate(async () => {
          const all = await (
            window as unknown as {
              boafodesk: { invoke(channel: string): Promise<Record<string, unknown>> };
            }
          ).boafodesk.invoke('settings:getAll');
          return all['preview.remoteContent.allowed'];
        }),
      )
      .toEqual([expect.stringMatching(/remote\.html$/)]);
    await expect(page.getByText('Could not remember the choice', { exact: false })).toHaveCount(0);
    for (const request of secure.requests) {
      expect(request.headers.referer).toBeUndefined();
      expect(request.headers.cookie).toBeUndefined();
      expect(request.headers.authorization).toBeUndefined();
    }
    expect(await externalOpens(app)).toEqual([]);
  } finally {
    await app.close();
    await secure.close();
  }
});

test('a blocked web link offers Open in browser and opens exactly that address on click', async () => {
  // A meta refresh never runs in the sandboxed frame, so a clicked link is the way out.
  const file = join(dir, 'redirect.html');
  const target = 'https://example.invalid/landing';
  writeFileSync(file, `<a id="away" href="${target}">Moved</a>`);

  const app = await launch([file]);
  try {
    await countExternalOpens(app);
    const page = await readyWindow(app);
    await openPreview(page, 'redirect.html');
    await previewFrame(page).locator('#away').click({ noWaitAfter: true });
    const open = page.getByRole('button', { name: 'Open in browser', exact: true });
    await expect(open).toBeVisible();
    // The tab loads its page again in place of the error page.
    await expect(previewFrame(page).locator('#away')).toBeVisible();
    expect(await externalOpens(app)).toEqual([]);

    await open.click();
    await expect.poll(() => externalOpens(app)).toEqual([target]);
  } finally {
    await app.close();
  }
});

test('HTML opens in the code editor, Preview splits right, and Open with lists the viewers', async () => {
  const file = join(dir, 'page.html');
  writeFileSync(file, '<h1>Page</h1>');
  const svg = join(dir, 'drawing.svg');
  writeFileSync(
    svg,
    '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><script>document.title="svg script ran"</script><rect width="40" height="40" fill="red"/></svg>',
  );

  const app = await launch([file, svg]);
  try {
    const page = await readyWindow(app);
    // The files open one after the other, and each new tab becomes active.
    // Wait for the last one, or it can take over after Preview is found, and
    // the click then waits on a button that is hidden.
    await expect(page.getByRole('tab', { name: /^drawing\.svg/ })).toBeVisible();
    await page.getByRole('tab', { name: /^page\.html/ }).click();
    await expect(page.getByRole('tab', { name: /^page\.html/ })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await expect(page.locator('[data-tab-kind="code"]:visible')).toBeVisible();
    await expect(page.locator('[data-tab-kind="html-preview"]')).toHaveCount(0);

    await page.getByRole('button', { name: 'Preview', exact: true }).click();
    const previewBox = await page.locator('[data-tab-kind="html-preview"]:visible').boundingBox();
    const codeBox = await page.locator('[data-tab-kind="code"]:visible').boundingBox();
    expect(previewBox?.x ?? 0).toBeGreaterThan(codeBox?.x ?? 0);

    await page.getByRole('tab', { name: /^drawing\.svg/ }).click();
    await expect(page.locator('[data-tab-kind="code"]:visible')).toBeVisible();
    await page.locator('body').focus();
    await page.keyboard.press(`${mod}+Shift+p`);
    await page.keyboard.type('Open with');
    await page.getByRole('option', { name: /^Open with/ }).click();
    await expect(page.getByRole('option', { name: /image/i })).toBeVisible();
    await page.getByRole('option', { name: /image/i }).click();
    await expect(page.locator('[data-tab-kind="image"]:visible')).toBeVisible();
    expect(await page.title()).not.toBe('svg script ran');
  } finally {
    await app.close();
  }
});

test('the preview tab survives a restart', async () => {
  const file = join(dir, 'restart.html');
  writeFileSync(file, '<h1 id="heading">Again</h1>');

  const first = await launch([file]);
  try {
    const page = await readyWindow(first);
    await openPreview(page, 'restart.html');
    await expect(previewFrame(page).locator('#heading')).toHaveText('Again');
    // Give the session write time to land before quitting.
    await page.waitForTimeout(1500);
  } finally {
    await first.close();
  }

  const second = await launch();
  try {
    const page = await readyWindow(second);
    await expect(previewFrame(page).locator('#heading')).toHaveText('Again');
  } finally {
    await second.close();
  }
});
