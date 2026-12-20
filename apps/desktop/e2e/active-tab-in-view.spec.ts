import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { _electron as electron, type ElectronApplication, type Page } from '@playwright/test';
import { expect, test } from './fixtures';

/** The active tab stays in view in the tab strip, in one row and on wrapped rows. */

const appDir = resolve(__dirname, '..');
const FILE_COUNT = 16;
const fileName = (i: number) => `Note-${String(i).padStart(2, '0')}.md`;

let root: string;
let app: ElectronApplication;
let page: Page;

function setSetting(key: string, value: unknown): Promise<unknown> {
  return page.evaluate(
    (request) =>
      (
        window as unknown as {
          boafodesk: { invoke(channel: string, request: unknown): Promise<unknown> };
        }
      ).boafodesk.invoke('settings:set', request),
    { key, value },
  );
}

/** How many pixels of the active tab are cut off by the strip. 0 when all of it shows. */
function hiddenPixels(): Promise<number> {
  return page.evaluate(() => {
    const strip = document.querySelector('.kd-dock .dv-tabs-container');
    const tab = strip?.querySelector('.dv-tab.dv-active-tab');
    if (!strip || !tab) return Infinity;
    const s = strip.getBoundingClientRect();
    const t = tab.getBoundingClientRect();
    return Math.round(
      Math.max(0, s.left - t.left, t.right - s.right, s.top - t.top, t.bottom - s.bottom),
    );
  });
}

async function expectActiveInView(title: string): Promise<void> {
  const tab = page.locator('.kd-dock .dv-tabs-container .dv-tab.dv-active-tab');
  await expect(tab).toContainText(title);
  await expect.poll(hiddenPixels, { message: `${title} is cut off` }).toBeLessThanOrEqual(1);
}

async function openAllFiles(): Promise<void> {
  for (let i = 0; i < FILE_COUNT; i += 1) {
    // Double-click, so each file gets a tab of its own.
    await page.getByRole('treeitem', { name: fileName(i) }).dblclick();
    await expectActiveInView(fileName(i));
  }
}

test.beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'boafodesk-active-tab-'));
  const project = join(root, 'proj');
  const userData = join(root, 'user-data');
  mkdirSync(project);
  mkdirSync(userData);
  for (let i = 0; i < FILE_COUNT; i += 1) {
    writeFileSync(join(project, fileName(i)), `# Note ${i}\n`);
  }
  app = await electron.launch({ args: ['.', `--user-data-dir=${userData}`], cwd: appDir });
  page = await app.firstWindow();
  await page.waitForLoadState('domcontentloaded');
  await expect(page.locator('.kd-dock').getByRole('tab')).toHaveCount(1);
  await app.evaluate(({ dialog }, folder) => {
    dialog.showOpenDialog = (async () => ({
      canceled: false,
      filePaths: [folder],
    })) as typeof dialog.showOpenDialog;
  }, project);
  await page.getByRole('button', { name: 'Add folder' }).first().click();
  await page.getByRole('treeitem', { name: 'proj' }).click();
  await expect(page.getByRole('treeitem', { name: fileName(0) })).toBeVisible();
});

test.afterEach(async () => {
  await app.close();
  rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

test('a tab that becomes active is in view in a one-row strip', async () => {
  test.setTimeout(90_000);
  await setSetting('workspace.tabs.wrap', false);
  await openAllFiles();
  const last = fileName(FILE_COUNT - 1);

  // A narrower window cuts the strip short on the side the active tab is.
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setSize(900, 700));
  await expectActiveInView(last);

  // Give the session file its delay, then restore it.
  await page.waitForTimeout(800);
  await page.reload();
  await expectActiveInView(last);

  await setSetting('workspace.tabs.wrap', true);
  await expectActiveInView(last);
  await setSetting('workspace.tabs.wrap', false);
  await expectActiveInView(last);

  // Scrolling away by hand sticks when the strip changes size.
  const strip = page.locator('.kd-dock .dv-tabs-container').first();
  await strip.hover();
  await page.mouse.wheel(0, -20_000);
  await expect.poll(() => strip.evaluate((el) => el.scrollLeft)).toBe(0);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setSize(1000, 700));
  await page.waitForTimeout(400);
  expect(await strip.evaluate((el) => el.scrollLeft)).toBe(0);

  // Opening the file again from the tree brings its tab back.
  await page.getByRole('treeitem', { name: 'proj' }).click();
  await page.getByRole('treeitem', { name: last }).click();
  await expectActiveInView(last);
});

test('a tab that becomes active is in view on rows past the limit', async () => {
  test.setTimeout(90_000);
  await setSetting('workspace.tabs.maxRows', 1);
  await openAllFiles();
});
