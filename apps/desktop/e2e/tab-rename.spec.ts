import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  _electron as electron,
  expect,
  test,
  type ElectronApplication,
  type Page,
} from '@playwright/test';
import { openFromNewMenu } from './fixtures';

/**
 * Renaming a terminal tab: the name wins over titles the shell sets, comes
 * back after a restart, and can be reset to the automatic title.
 */

const appDir = resolve(__dirname, '..');
const mod = process.platform === 'darwin' ? 'Meta' : 'Control';

let root: string;
let userData: string;

test.beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'boafodesk-rename-'));
  userData = join(root, 'user-data');
  mkdirSync(userData);
});

test.afterEach(() => {
  rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

async function launch(): Promise<{ app: ElectronApplication; page: Page }> {
  const app = await electron.launch({ args: ['.', `--user-data-dir=${userData}`], cwd: appDir });
  const page = await app.firstWindow();
  await page.waitForLoadState('domcontentloaded');
  return { app, page };
}

const terminalTab = (page: Page) =>
  page.getByRole('tab').filter({ has: page.locator('[data-badge=">_"]') });

async function runInTerminal(page: Page, command: string): Promise<void> {
  await page.locator('[data-tab-kind="terminal"] .xterm').first().click();
  await page.keyboard.type(command);
  await page.keyboard.press('Enter');
}

test('a renamed terminal tab keeps its name over shell titles and across a restart', async () => {
  test.setTimeout(120_000);
  let { app, page } = await launch();
  try {
    await openFromNewMenu(page, 'Terminal');
    await expect(page.locator('[data-tab-kind="terminal"] .xterm')).toBeVisible();

    await terminalTab(page).click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Rename tab' }).click();
    const input = page.getByRole('combobox');
    await expect(input).toBeFocused();
    await page.keyboard.press(`${mod}+a`);
    await page.keyboard.type('Build server');
    await expect(page.getByRole('option', { name: 'Rename to "Build server"' })).toBeVisible();
    await page.keyboard.press('Enter');
    await expect(terminalTab(page)).toHaveAccessibleName(/^Build server/);

    // A title set by the shell (OSC 2) does not replace the name.
    await runInTerminal(page, "printf '\\033]2;shell-title\\007'");
    await page.waitForTimeout(1000);
    await expect(terminalTab(page)).toHaveAccessibleName(/^Build server/);

    await app.close();
    ({ app, page } = await launch());
    await expect(terminalTab(page)).toHaveAccessibleName(/^Build server/, { timeout: 20_000 });

    // Back to the automatic title from the command palette.
    await terminalTab(page).click();
    await page.keyboard.press(`${mod}+Shift+p`);
    await page.keyboard.type('Rename tab');
    await page.getByRole('option', { name: /^Rename tab/ }).click();
    await page.getByRole('option', { name: /^Use the automatic name/ }).click();
    await expect(terminalTab(page)).not.toHaveAccessibleName(/^Build server/);
  } finally {
    await app.close();
  }
});
