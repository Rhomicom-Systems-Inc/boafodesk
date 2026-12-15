import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import {
  _electron as electron,
  expect,
  test,
  type ConsoleMessage,
  type ElectronApplication,
  type Page,
} from '@playwright/test';
import { appDir, wcagTags } from './fixtures';
import {
  ENCRYPTED_PDF_PASSWORD,
  writeViewerFixtures,
  type ViewerFixtures,
} from './viewer-fixtures';

/**
 * M5.9 checks for the image and PDF viewers. They run against the built app
 * (run `pnpm build` first). Files open through File > Open file, with the
 * open dialog answered in main. The fixtures come from viewer-fixtures, which
 * writes every file at test time.
 */

let dir: string;
let fixtures: ViewerFixtures;

test.beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'boafodesk-viewers-'));
  fixtures = writeViewerFixtures(join(dir, 'files'));
});

test.afterAll(() => {
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

let userData: string;

test.beforeEach(() => {
  userData = mkdtempSync(join(tmpdir(), 'boafodesk-viewers-user-'));
});

test.afterEach(() => {
  rmSync(userData, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

function launch(): Promise<ElectronApplication> {
  return electron.launch({ args: ['.', `--user-data-dir=${userData}`], cwd: appDir });
}

async function readyWindow(app: ElectronApplication): Promise<Page> {
  const page = await app.firstWindow();
  await expect(page.getByRole('button', { name: /^Open file/ }).first()).toBeVisible();
  return page;
}

/** Answers the open dialog with `paths` and clicks File > Open file. */
async function openFiles(app: ElectronApplication, paths: string[]): Promise<void> {
  await app.evaluate(({ dialog, BrowserWindow, Menu }, picked) => {
    dialog.showOpenDialog = (() =>
      Promise.resolve({ canceled: false, filePaths: picked })) as typeof dialog.showOpenDialog;
    const item = Menu.getApplicationMenu()?.getMenuItemById('open-file');
    if (!item) throw new Error('No menu item open-file');
    const win = BrowserWindow.getAllWindows()[0];
    (item.click as (event: unknown, win: unknown, contents: unknown) => void)(
      {},
      win,
      win?.webContents,
    );
  }, paths);
}

/** Records the address of every request the app's session makes, so a test can look for network use. */
async function recordRequests(app: ElectronApplication): Promise<void> {
  await app.evaluate(({ session }) => {
    const seen: string[] = [];
    (globalThis as unknown as { kdRequests: string[] }).kdRequests = seen;
    session.defaultSession.webRequest.onBeforeRequest((details, callback) => {
      seen.push(details.url);
      callback({});
    });
  });
}

function requestsSeen(app: ElectronApplication): Promise<string[]> {
  return app.evaluate(() => (globalThis as unknown as { kdRequests: string[] }).kdRequests);
}

/** Replaces the system's "open this address" so a link click is recorded and nothing opens. */
async function recordExternalOpens(app: ElectronApplication): Promise<void> {
  await app.evaluate(({ shell }) => {
    const opened: string[] = [];
    (globalThis as unknown as { kdOpened: string[] }).kdOpened = opened;
    shell.openExternal = ((url: string) => {
      opened.push(url);
      return Promise.resolve();
    }) as typeof shell.openExternal;
  });
}

function externalOpens(app: ElectronApplication): Promise<string[]> {
  return app.evaluate(() => (globalThis as unknown as { kdOpened: string[] }).kdOpened);
}

const renderedPage = (page: Page, number = 1) =>
  page.locator(`.kd-pdf:visible .kd-pdf-page[data-page="${number}"][data-state="rendered"]`);

/** True when the canvas of a drawn page has at least one pixel that is not white. */
function pageHasInk(page: Page, number = 1): Promise<boolean> {
  return page.evaluate((n) => {
    const canvas = document.querySelector<HTMLCanvasElement>(
      `.kd-pdf-page[data-page="${n}"] canvas`,
    );
    const context = canvas?.getContext('2d');
    if (!canvas || !context || canvas.width === 0) return false;
    const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
    for (let i = 0; i < data.length; i += 4) {
      if ((data[i] ?? 255) < 250 || (data[i + 1] ?? 255) < 250 || (data[i + 2] ?? 255) < 250) {
        return true;
      }
    }
    return false;
  }, number);
}

/** True when any part of the numbered page is inside the visible part of the scroller. */
function pageInView(page: Page, number: number): Promise<boolean> {
  return page.evaluate((n) => {
    const scroller = document.querySelector<HTMLElement>('.kd-pdf-scroller:not([hidden])');
    const target = scroller?.querySelector<HTMLElement>(`.kd-pdf-page[data-page="${n}"]`);
    if (!scroller || !target) return false;
    const frame = scroller.getBoundingClientRect();
    const box = target.getBoundingClientRect();
    return box.bottom > frame.top && box.top < frame.bottom;
  }, number);
}

/** Collects what a PDF could do if a script, a launch action or a font ran: windows, navigation and console. */
function watchPage(page: Page) {
  const messages: string[] = [];
  const errors: string[] = [];
  const onConsole = (message: ConsoleMessage) =>
    messages.push(`${message.type()}: ${message.text()}`);
  page.on('console', onConsole);
  page.on('pageerror', (error) => errors.push(error.message));
  const url = page.url();
  return {
    messages,
    errors,
    url,
    stop: () => page.off('console', onConsole),
  };
}

async function expectNothingRan(
  app: ElectronApplication,
  page: Page,
  watch: ReturnType<typeof watchPage>,
) {
  expect(app.windows()).toHaveLength(1);
  expect(page.url()).toBe(watch.url);
  const globals = await page.evaluate(() => {
    const scope = globalThis as unknown as Record<string, unknown>;
    return { script: scope['kdScriptRan'], font: scope['kdFontMatrixRan'] };
  });
  expect(globals).toEqual({ script: undefined, font: undefined });
  expect(watch.messages.filter((line) => /alert|script ran|pwned/i.test(line))).toEqual([]);
  expect(watch.errors).toEqual([]);
}

test.describe('image viewer', () => {
  test('every raster type opens from Open file and draws', async () => {
    const app = await launch();
    try {
      const page = await readyWindow(app);
      for (const extension of ['png', 'jpg', 'gif', 'webp', 'avif', 'bmp', 'ico'] as const) {
        await openFiles(app, [fixtures.images[extension]]);
        const tab = page.getByRole('tab', { name: new RegExp(`^sample\\.${extension}`) });
        await expect(tab).toBeVisible();
        await tab.click();
        await expect
          .poll(
            () =>
              page.evaluate(() => {
                const image = document.querySelector<HTMLImageElement>(
                  '.kd-image-stage img:not([hidden])',
                );
                return image ? image.complete && image.naturalWidth > 0 : false;
              }),
            { message: `${extension} draws` },
          )
          .toBe(true);
        await expect(page.getByText(/^16 x 16 px, /)).toBeVisible();
      }
    } finally {
      await app.close();
    }
  });

  test('zooms with the keyboard and the buttons, and passes axe', async () => {
    const app = await launch();
    try {
      const page = await readyWindow(app);
      await openFiles(app, [fixtures.images['png']]);
      const viewport = page.locator('.kd-image-viewport');
      await expect(page.locator('.kd-image-stage img')).toBeVisible();
      await viewport.focus();
      const mod = process.platform === 'darwin' ? 'Meta' : 'Control';
      await page.keyboard.press(`${mod}+1`);
      await expect(page.locator('.kd-image .kd-media-zoom')).toHaveText('100%');
      await page.keyboard.press(`${mod}+=`);
      await expect(page.locator('.kd-image .kd-media-zoom')).toHaveText('125%');
      await page.keyboard.press(`${mod}+-`);
      await page.keyboard.press(`${mod}+-`);
      await expect(page.locator('.kd-image .kd-media-zoom')).toHaveText('75%');
      await page.getByRole('button', { name: 'Fit to window' }).click();
      await expect(page.getByRole('button', { name: 'Fit to window' })).toHaveAttribute(
        'aria-pressed',
        'true',
      );
      const results = await new AxeBuilder({ page })
        .include('.kd-image')
        .withTags(wcagTags)
        // The default mode opens a blank page to finish the run, which Electron cannot do.
        .setLegacyMode(true)
        .analyze();
      expect(results.violations).toEqual([]);
    } finally {
      await app.close();
    }
  });

  test('keeps its zoom after a restart', async () => {
    let app = await launch();
    try {
      const page = await readyWindow(app);
      await openFiles(app, [fixtures.images['png']]);
      await expect(page.locator('.kd-image-stage img')).toBeVisible();
      await page.getByRole('button', { name: 'Actual size' }).click();
      await page.getByRole('button', { name: 'Zoom in' }).click();
      await expect(page.locator('.kd-image .kd-media-zoom')).toHaveText('125%');
    } finally {
      await app.close();
    }
    app = await launch();
    try {
      const page = await readyWindow(app);
      await expect(page.getByRole('tab', { name: /^sample\.png/ })).toBeVisible();
      await expect(page.locator('.kd-image .kd-media-zoom')).toHaveText('125%');
    } finally {
      await app.close();
    }
  });

  // From M5.16 a file over its viewer's limit opens in the binary view (record 0033, row 10).
  test('a 70 MB image and a 300 MB PDF open in the binary view, and no editor tab opens', async () => {
    const app = await launch();
    try {
      const page = await readyWindow(app);
      await openFiles(app, [fixtures.hugePng]);
      await expect(
        page.getByText(
          /huge\.png is over the 64 MB limit of .* tabs, so it opened in the binary view/,
        ),
      ).toBeVisible();
      await expect(page.getByRole('tab', { name: /^huge\.png/ })).toBeVisible();
      await openFiles(app, [fixtures.hugePdf]);
      await expect(
        page.getByText(
          /huge\.pdf is over the 256 MB limit of .* tabs, so it opened in the binary view/,
        ),
      ).toBeVisible();
      await expect(page.getByRole('tab', { name: /^huge\.pdf/ })).toBeVisible();
      await expect(page.locator('.kd-binary')).toHaveCount(2);
      await expect(page.locator('.kd-image, .kd-pdf')).toHaveCount(0);
      await expect(page.locator('.cm-editor')).toHaveCount(0);
    } finally {
      await app.close();
    }
  });
});

test.describe('PDF viewer', () => {
  test('draws a document with a real worker, a text layer and no network', async () => {
    const app = await launch();
    try {
      await recordRequests(app);
      const page = await readyWindow(app);
      const watch = watchPage(page);
      await openFiles(app, [fixtures.pdfs.outline]);
      await expect(renderedPage(page)).toBeVisible();
      await expect.poll(() => pageHasInk(page)).toBe(true);
      await expect(page.locator('.kd-pdf-page[data-page="1"] .kd-pdf-text')).toContainText(
        'Page 1 of the sample document',
      );
      // A worker from the app's own files, not the fallback that runs on the window's thread.
      expect(page.workers().some((worker) => /pdf\.worker/.test(worker.url()))).toBe(true);
      expect(watch.messages.filter((line) => /fake worker/i.test(line))).toEqual([]);
      // The picture and font decoders are WebAssembly, so the worker must be allowed to run it.
      const worker = page.workers().find((candidate) => /pdf\.worker/.test(candidate.url()));
      const wasmRuns = await worker?.evaluate(() =>
        WebAssembly.instantiate(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0])).then(
          () => true,
          () => false,
        ),
      );
      expect(wasmRuns).toBe(true);
      const outside = (await requestsSeen(app)).filter(
        (url) => !/^(file|kd-file|devtools|data|blob|chrome-extension):/.test(url),
      );
      expect(outside).toEqual([]);
      await expectNothingRan(app, page, watch);
      watch.stop();
    } finally {
      await app.close();
    }
  });

  test('the outline shows in the Outline view and goes to the page', async () => {
    const app = await launch();
    try {
      const page = await readyWindow(app);
      await openFiles(app, [fixtures.pdfs.outline]);
      await expect(renderedPage(page)).toBeVisible();
      await page
        .getByRole('navigation', { name: 'Sidebar views' })
        .getByRole('button', { name: 'Outline' })
        .click();
      const tree = page.getByRole('tree', { name: /outline/i });
      await expect(tree.getByRole('treeitem')).toHaveText([
        'Chapter One',
        'Chapter Two',
        'Section Two A',
      ]);
      await tree.getByRole('treeitem', { name: 'Section Two A' }).click();
      await expect(page.locator('.kd-pdf-page-input')).toHaveValue('5');
    } finally {
      await app.close();
    }
  });

  test('finds text in the whole document and steps between matches', async () => {
    const app = await launch();
    try {
      const page = await readyWindow(app);
      await openFiles(app, [fixtures.pdfs.outline]);
      await expect(renderedPage(page)).toBeVisible();
      await page.locator('.kd-pdf-scroller').focus();
      const mod = process.platform === 'darwin' ? 'Meta' : 'Control';
      await page.keyboard.press(`${mod}+f`);
      const input = page.getByRole('searchbox', { name: 'Find in document' });
      await expect(input).toBeFocused();
      await input.fill('needle');
      await expect(page.locator('.kd-pdf-findbar [role="status"]')).toHaveText('1 of 3');
      await expect.poll(() => pageInView(page, 2)).toBe(true);
      await input.press('Enter');
      await expect(page.locator('.kd-pdf-findbar [role="status"]')).toHaveText('2 of 3');
      await expect.poll(() => pageInView(page, 4)).toBe(true);
      await input.press('Shift+Enter');
      await expect(page.locator('.kd-pdf-findbar [role="status"]')).toHaveText('1 of 3');
      await input.fill('absent words');
      await expect(page.locator('.kd-pdf-findbar [role="status"]')).toHaveText('No matches');
      await input.press('Escape');
      await expect(page.locator('.kd-pdf-findbar')).toBeHidden();
    } finally {
      await app.close();
    }
  });

  test('an internal link moves to its page and a web link goes to the system browser', async () => {
    const app = await launch();
    try {
      await recordExternalOpens(app);
      const page = await readyWindow(app);
      await openFiles(app, [fixtures.pdfs.outline]);
      await expect(renderedPage(page)).toBeVisible();
      const links = page.locator('.kd-pdf-page[data-page="1"] .kd-pdf-link');
      await expect(links).toHaveCount(2);
      await links.first().click();
      await expect.poll(() => externalOpens(app)).toEqual(['https://example.com/']);
      await links.nth(1).click();
      await expect(page.locator('.kd-pdf-page-input')).toHaveValue('3');
      expect(app.windows()).toHaveLength(1);
    } finally {
      await app.close();
    }
  });

  test('page box, zoom buttons and keys work, and the tab passes axe', async () => {
    const app = await launch();
    try {
      const page = await readyWindow(app);
      await openFiles(app, [fixtures.pdfs.outline]);
      await expect(renderedPage(page)).toBeVisible();
      const pageBox = page.getByRole('textbox', { name: 'Page number' });
      await pageBox.fill('4');
      await pageBox.press('Enter');
      await expect(renderedPage(page, 4)).toBeVisible();
      await page.getByRole('button', { name: 'Zoom in' }).click();
      await expect(page.locator('.kd-pdf .kd-media-zoom[aria-live]')).toHaveText(/^\d+%$/);
      await page.getByRole('button', { name: 'Fit page' }).click();
      await page.getByRole('button', { name: 'Fit width' }).click();
      const results = await new AxeBuilder({ page })
        .include('.kd-pdf')
        .withTags(wcagTags)
        .setLegacyMode(true)
        .analyze();
      expect(results.violations).toEqual([]);
    } finally {
      await app.close();
    }
  });

  test('scripts, launch actions and the font matrix pattern run nothing', async () => {
    const app = await launch();
    try {
      await recordRequests(app);
      await recordExternalOpens(app);
      const page = await readyWindow(app);
      const watch = watchPage(page);
      for (const key of ['javascript', 'launch', 'fontMatrix'] as const) {
        await openFiles(app, [fixtures.pdfs[key]]);
        const name = key === 'fontMatrix' ? 'font-matrix' : key;
        const tab = page.getByRole('tab', { name: new RegExp(`^${name}\\.pdf`) });
        await expect(tab).toBeVisible();
        await tab.click();
        await expect(renderedPage(page)).toBeVisible();
        await page
          .locator('.kd-pdf-page[data-page="1"] .kd-pdf-link')
          .evaluateAll((links) => links.forEach((link) => (link as HTMLElement).click()));
        await expectNothingRan(app, page, watch);
      }
      expect(await externalOpens(app)).toEqual([]);
      const outside = (await requestsSeen(app)).filter(
        (url) => !/^(file|kd-file|devtools|data|blob|chrome-extension):/.test(url),
      );
      expect(outside).toEqual([]);
      watch.stop();
    } finally {
      await app.close();
    }
  });

  test('a damaged file shows an error', async () => {
    const app = await launch();
    try {
      const page = await readyWindow(app);
      await openFiles(app, [fixtures.pdfs.damaged]);
      await expect(page.getByRole('alert').filter({ hasText: /damaged/ })).toBeVisible();
      await expect(page.locator('.kd-pdf-page')).toHaveCount(0);
    } finally {
      await app.close();
    }
  });

  test('a password protected file asks for the password and never stores it', async () => {
    const app = await launch();
    try {
      const page = await readyWindow(app);
      await openFiles(app, [fixtures.pdfs.encrypted]);
      const field = page.getByRole('textbox', { name: 'Password' });
      await expect(field).toBeVisible();
      await field.fill('wrong');
      await field.press('Enter');
      await expect(page.getByRole('alert').filter({ hasText: /not correct/ })).toBeVisible();
      await page.getByRole('textbox', { name: 'Password' }).fill(ENCRYPTED_PDF_PASSWORD);
      await page.getByRole('textbox', { name: 'Password' }).press('Enter');
      await expect(renderedPage(page)).toBeVisible();
      await expect(page.locator('.kd-pdf-page[data-page="1"] .kd-pdf-text')).toContainText(
        'Encrypted page 1',
      );
      const stored = await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]));
      expect(stored).not.toContain(ENCRYPTED_PDF_PASSWORD);
    } finally {
      await app.close();
    }
  });

  test('draws text without embedded fonts, East Asian text and JPEG 2000 pictures', async () => {
    const app = await launch();
    try {
      const page = await readyWindow(app);
      const watch = watchPage(page);
      for (const [file, tabName] of [
        [fixtures.pdfs.standardFonts, 'standard-fonts.pdf'],
        [fixtures.pdfs.cjk, 'cjk.pdf'],
        [fixtures.pdfs.jpx, 'jpx.pdf'],
      ] as const) {
        await openFiles(app, [file]);
        const tab = page.getByRole('tab', { name: new RegExp(`^${tabName.replace('.', '\\.')}`) });
        await expect(tab).toBeVisible();
        await tab.click();
        await expect(renderedPage(page)).toBeVisible();
        await expect.poll(() => pageHasInk(page), { message: `${tabName} has ink` }).toBe(true);
      }
      expect(watch.messages.filter((line) => /^(error|warning)/.test(line))).toEqual([]);
      watch.stop();
    } finally {
      await app.close();
    }
  });

  test('keeps zoom and page after a restart', async () => {
    let app = await launch();
    try {
      const page = await readyWindow(app);
      await openFiles(app, [fixtures.pdfs.outline]);
      await expect(renderedPage(page)).toBeVisible();
      await page.getByRole('button', { name: 'Zoom in' }).click();
      const zoom = await page.locator('.kd-pdf .kd-media-zoom[aria-live]').textContent();
      const pageBox = page.getByRole('textbox', { name: 'Page number' });
      await pageBox.fill('3');
      await pageBox.press('Enter');
      await expect(renderedPage(page, 3)).toBeVisible();
      await expect(page.locator('.kd-pdf-page-input')).toHaveValue('3');
      await expect(page.locator('.kd-pdf-scroller')).toBeVisible();
      await page.waitForTimeout(800);
      expect(zoom).toMatch(/^\d+%$/);
      await app.evaluate(() => undefined);
      test.info().annotations.push({ type: 'zoom', description: String(zoom) });
      await app.close();
      app = await launch();
      const again = await readyWindow(app);
      await expect(again.getByRole('tab', { name: /^outline\.pdf/ })).toBeVisible();
      await expect(again.locator('.kd-pdf-page-input')).toHaveValue('3');
      await expect(again.locator('.kd-pdf .kd-media-zoom[aria-live]')).toHaveText(zoom ?? '');
    } finally {
      await app.close();
    }
  });
});

test.describe('PDF speed and memory on 1,000 pages', () => {
  test.setTimeout(240_000);

  test('the first page draws in under 2 seconds and scrolling stays under 500 MB', async () => {
    const app = await launch();
    try {
      const page = await readyWindow(app);
      const sample = () =>
        app.evaluate(({ app: electronApp }) => {
          const metrics = electronApp.getAppMetrics();
          const kb = (type: string) =>
            metrics
              .filter((metric) => metric.type === type)
              .reduce((sum, metric) => sum + metric.memory.workingSetSize, 0);
          return {
            renderers: kb('Tab'),
            all: metrics.reduce((sum, metric) => sum + metric.memory.workingSetSize, 0),
          };
        });
      const baseline = await sample();
      await page.evaluate(() => {
        const scope = window as unknown as { kdT0: number; kdFirstDrawn?: number };
        scope.kdT0 = performance.now();
        const observer = new MutationObserver(() => {
          if (document.querySelector('.kd-pdf-page[data-state="rendered"]')) {
            scope.kdFirstDrawn = performance.now();
            observer.disconnect();
          }
        });
        observer.observe(document.body, {
          subtree: true,
          childList: true,
          attributes: true,
          attributeFilter: ['data-state'],
        });
      });
      await openFiles(app, [fixtures.pdfs.long]);
      await expect
        .poll(() =>
          page.evaluate(() => (window as unknown as { kdFirstDrawn?: number }).kdFirstDrawn),
        )
        .toBeGreaterThan(0);
      const firstDrawMs = await page.evaluate(() => {
        const scope = window as unknown as { kdT0: number; kdFirstDrawn: number };
        return scope.kdFirstDrawn - scope.kdT0;
      });

      let peakRenderers = 0;
      let peakAll = 0;
      const scrollOnce = (): Promise<boolean> =>
        page.evaluate(async () => {
          const scroller = document.querySelector<HTMLElement>('.kd-pdf-scroller');
          if (!scroller) throw new Error('No PDF scroller');
          const before = scroller.scrollTop;
          scroller.scrollTop = before + scroller.clientHeight * 3;
          await new Promise((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(resolve)),
          );
          await new Promise((resolve) => setTimeout(resolve, 20));
          return scroller.scrollTop > before;
        });
      let steps = 0;
      while (await scrollOnce()) {
        steps += 1;
        if (steps % 10 === 0) {
          const now = await sample();
          peakRenderers = Math.max(peakRenderers, now.renderers);
          peakAll = Math.max(peakAll, now.all);
        }
      }
      const lastPage = await page.locator('.kd-pdf-page-input').inputValue();
      expect(lastPage).toBe('1000');
      const livePages = await page.locator('.kd-pdf-page[data-state="rendered"]').count();
      const rendererMb = Math.round(peakRenderers / 1024);
      const allMb = Math.round(peakAll / 1024);
      test.info().annotations.push({
        type: 'spike',
        description: `first draw ${Math.round(firstDrawMs)} ms, ${steps} scroll steps, renderer peak ${rendererMb} MB, app peak ${allMb} MB, ${livePages} pages drawn at the end`,
      });
      console.log(
        `PDF spike: first draw ${Math.round(firstDrawMs)} ms, renderer peak ${rendererMb} MB (idle ${Math.round(baseline.renderers / 1024)} MB), app peak ${allMb} MB (idle ${Math.round(baseline.all / 1024)} MB), ${steps} steps, ${livePages} drawn at the end`,
      );
      expect(firstDrawMs).toBeLessThan(2000);
      expect(rendererMb).toBeLessThan(500);
      expect(livePages).toBeLessThan(40);
    } finally {
      await app.close();
    }
  });
});
