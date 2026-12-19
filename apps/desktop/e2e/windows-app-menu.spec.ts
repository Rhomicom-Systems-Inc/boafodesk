import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  _electron as electron,
  expect,
  test,
  type ElectronApplication,
  type Page,
} from '@playwright/test';
import { appDir } from './fixtures';

/**
 * Windows draws no menu bar under the app's title bar, so a title bar button
 * and F10 open the application menu. The app runs with BOAFODESK_E2E=1: main
 * keeps the menu instead of showing it, and the test lists and picks items
 * through main. Run `pnpm build` first. Windows only.
 */

test.skip(process.platform !== 'win32', 'The menu button is only drawn on Windows.');

interface MenuEntry {
  id?: string;
  label?: string;
  role?: string;
  enabled: boolean;
}

interface MenuDriver {
  open(): MenuEntry[] | null;
  choose(key: string): boolean;
}

let dir: string;
let app: ElectronApplication;
let page: Page;

test.beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'boafodesk-app-menu-'));
  app = await electron.launch({
    args: ['.', `--user-data-dir=${join(dir, 'user')}`],
    cwd: appDir,
    env: { ...process.env, BOAFODESK_E2E: '1' },
  });
  page = await app.firstWindow();
  await expect(page.getByRole('button', { name: 'New', exact: true })).toBeVisible();
});

test.afterEach(async () => {
  await app.close();
  await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

/** Waits until main holds a menu and returns its items. */
async function openMenuIds(): Promise<string[]> {
  let ids: string[] = [];
  await expect
    .poll(async () => {
      const items = await app.evaluate(() =>
        (globalThis as unknown as { boafodeskE2eMenus: MenuDriver }).boafodeskE2eMenus.open(),
      );
      ids = (items ?? []).flatMap((item) => (item.id !== undefined ? [item.id] : []));
      return ids.length > 0;
    })
    .toBe(true);
  return ids;
}

test('the title bar button opens the application menu, and its items run', async () => {
  const notes = join(dir, 'notes.md');
  await writeFile(notes, '# Notes\n');
  await app.evaluate(
    ({ dialog }, picked) => {
      dialog.showOpenDialog = (() =>
        Promise.resolve({ canceled: false, filePaths: picked })) as typeof dialog.showOpenDialog;
    },
    [notes],
  );

  await page.getByRole('button', { name: 'Application menu' }).click();
  const ids = await openMenuIds();
  expect(ids).toEqual(
    expect.arrayContaining([
      'new-terminal',
      'open-file',
      'connect-to',
      'save',
      'save-as',
      'close-tab',
    ]),
  );

  const chosen = await app.evaluate(() =>
    (globalThis as unknown as { boafodeskE2eMenus: MenuDriver }).boafodeskE2eMenus.choose(
      'open-file',
    ),
  );
  expect(chosen).toBe(true);
  await expect(page.getByRole('tab', { name: /^notes\.md/ })).toBeVisible();
});

test('F10 opens the application menu', async () => {
  await page.locator('body').focus();
  await page.keyboard.press('F10');
  expect(await openMenuIds()).toContain('save-as');
});
