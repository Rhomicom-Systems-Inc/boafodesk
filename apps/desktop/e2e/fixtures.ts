import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  _electron as electron,
  expect,
  test as base,
  type ElectronApplication,
  type Page,
} from '@playwright/test';

/** Absolute path of apps/desktop, where the built app lives. */
export const appDir = resolve(__dirname, '..');

/**
 * Playwright starts Electron with --password-store=basic, so on Linux the app
 * gets no OS key store and cannot save passwords. Tests that save one skip there.
 */
export const noOsKeyStore = process.platform === 'linux';
export const noOsKeyStoreReason =
  'Playwright starts Electron with --password-store=basic, so Linux has no OS key store';

/** WCAG 2.1 level A and AA, the accessibility bar for every screen. */
export const wcagTags = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'];

export interface AppFixtures {
  /** A fresh, empty user-data folder, removed after the test. */
  userDataDir: string;
  /** The running app, started on `userDataDir`. */
  electronApp: ElectronApplication;
  /** The app's first window, with the renderer loaded. */
  page: Page;
}

export const test = base.extend<AppFixtures>({
  // Playwright requires the first argument of a fixture to be a destructuring pattern.
  // eslint-disable-next-line no-empty-pattern
  userDataDir: async ({}, use) => {
    const dir = await mkdtemp(join(tmpdir(), 'boafodesk-e2e-'));
    await use(dir);
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  },

  electronApp: async ({ userDataDir }, use) => {
    const app = await electron.launch({
      args: ['.', `--user-data-dir=${userDataDir}`],
      cwd: appDir,
    });
    await use(app);
    await app.close();
  },

  page: async ({ electronApp }, use) => {
    const page = await electronApp.firstWindow();
    await page.waitForLoadState('domcontentloaded');
    await use(page);
  },
});

/** Returns a button inside the Activity Bar's vertical Workbench toolbar. */
export function workbenchAction(page: Page, name: string) {
  return page
    .getByRole('toolbar', { name: 'Workbench' })
    .getByRole('button', { name, exact: true });
}

/** Opens the Activity Bar "New" menu and clicks the named item. */
export async function openFromNewMenu(page: Page, itemName: string): Promise<void> {
  await workbenchAction(page, 'New').click();
  await page
    .getByRole('menu', { name: 'New tab' })
    .getByRole('menuitem', { name: itemName, exact: true })
    .click();
}

export { expect };
