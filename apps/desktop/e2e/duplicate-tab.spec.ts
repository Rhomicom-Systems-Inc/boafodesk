import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  _electron as electron,
  expect,
  test,
  type ElectronApplication,
  type Page,
} from '@playwright/test';
import {
  startTestServer,
  type TestServer,
} from '../../../packages/ssh/src/main/test-support/ssh-server';
import { noOsKeyStore, noOsKeyStoreReason } from './fixtures';

/**
 * Duplicate tab: a local terminal copy starts in the folder the original is
 * in now, and an SSH copy connects again with the saved password and changes
 * into the folder the original shell reported with OSC 7. Both keep the name
 * the user gave the original.
 */

const appDir = resolve(__dirname, '..');
const PASSWORD = 'e2e-Dup-Pa55word-41b9';
const REMOTE_FOLDER = "/srv/it's here";

let root: string;
let home: string;
let userData: string;

test.beforeEach(() => {
  // realpath, because macOS reports /var/folders as /private/var/folders.
  root = realpathSync(mkdtempSync(join(tmpdir(), 'boafodesk-dup-')));
  home = join(root, 'home');
  userData = join(root, 'user-data');
  for (const dir of [home, userData]) mkdirSync(dir);
  // An empty rc file keeps a fresh zsh from asking setup questions.
  writeFileSync(join(home, '.zshrc'), '');
});

test.afterEach(() => {
  rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

async function launch(): Promise<{ app: ElectronApplication; page: Page }> {
  const app = await electron.launch({
    args: ['.', `--user-data-dir=${userData}`],
    cwd: appDir,
    env: { ...process.env, HOME: home, USERPROFILE: home },
  });
  const page = await app.firstWindow();
  await page.waitForLoadState('domcontentloaded');
  // Terminal text is read from the DOM renderer's rows.
  await page.evaluate(() =>
    (
      window as unknown as {
        boafodesk: { invoke(channel: string, request: unknown): Promise<void> };
      }
    ).boafodesk.invoke('settings:set', { key: 'terminal.gpuRendering', value: false }),
  );
  await page.reload();
  await page.waitForLoadState('domcontentloaded');
  return { app, page };
}

const dockTabs = (page: Page) => page.locator('.kd-dock').getByRole('tab');

function visibleText(page: Page, kind: 'terminal' | 'ssh'): Promise<string> {
  return page
    .locator(`[data-tab-kind="${kind}"]:visible .xterm-rows`)
    .first()
    .evaluate((el) => (el.textContent ?? '').replace(/\u00a0/g, ' '));
}

test.describe('local terminal', () => {
  test.skip(process.platform === 'win32', 'Windows shells report no folder without OSC 7');

  test('a duplicate opens next to the original in its current folder with its name', async () => {
    test.setTimeout(120_000);
    const folder = join(root, 'work dir');
    mkdirSync(folder);
    const { app, page } = await launch();
    try {
      await page.getByRole('button', { name: 'New Terminal' }).click();
      const original = page.locator('[data-tab-kind="terminal"]:visible .xterm');
      await expect(original).toBeVisible();
      await original.click();
      await page.keyboard.type(`cd '${folder}' && echo ready-$((6*7))`);
      await page.keyboard.press('Enter');
      await expect
        .poll(() => visibleText(page, 'terminal'), { timeout: 20_000 })
        .toContain('ready-42');
      const before = await dockTabs(page).count();

      const terminalTabs = page.getByRole('tab').filter({ has: page.locator('[data-badge=">_"]') });
      const terminalTab = terminalTabs.first();
      await terminalTab.click({ button: 'right' });
      await page.getByRole('menuitem', { name: 'Rename tab' }).click();
      await page.getByRole('combobox').fill('Build server');
      await expect(page.getByRole('option', { name: 'Rename to "Build server"' })).toBeVisible();
      await page.keyboard.press('Enter');
      await expect(terminalTab).toHaveAccessibleName(/^Build server/);

      await terminalTab.click({ button: 'right' });
      await page.getByRole('menuitem', { name: 'Duplicate' }).click();
      await expect(dockTabs(page)).toHaveCount(before + 1);
      await expect(page.locator('[data-tab-kind="terminal"]')).toHaveCount(2);
      await expect(terminalTabs.nth(1)).toHaveAccessibleName(/^Build server/);

      const copy = page.locator('[data-tab-kind="terminal"]:visible .xterm');
      await expect(copy).toBeVisible();
      await copy.click();
      await page.keyboard.type('echo "at:$(pwd)"');
      await page.keyboard.press('Enter');
      await expect
        .poll(() => visibleText(page, 'terminal'), { timeout: 20_000 })
        .toContain(`at:${folder}`);
      // The copy is a new shell: none of the original's output is in it.
      expect(await visibleText(page, 'terminal')).not.toContain('ready-42');
    } finally {
      await app.close();
    }
  });
});

test.describe('SSH', () => {
  test.skip(noOsKeyStore, noOsKeyStoreReason);
  let server: TestServer;

  test.beforeEach(async () => {
    const reported = `file://box${REMOTE_FOLDER.split('/').map(encodeURIComponent).join('/')}`;
    server = await startTestServer({
      users: { tester: { password: PASSWORD } },
      shellGreeting: `welcome\r\n\x1b]7;${reported}\x07`,
    });
  });

  test.afterEach(async () => {
    await server.close();
  });

  test('a duplicate reconnects with the saved password, changes into the reported folder and keeps its name', async () => {
    test.setTimeout(120_000);
    const { app, page } = await launch();
    try {
      await page.getByRole('button', { name: 'New SSH session' }).click();
      const editor = page.locator('[data-tab-kind="ssh-profile"]');
      await editor.getByLabel('Name', { exact: true }).fill('Dup server');
      await editor.getByLabel('Host', { exact: true }).fill('127.0.0.1');
      await editor.getByLabel('Port', { exact: true }).fill(String(server.port));
      await editor.getByLabel('User name', { exact: true }).fill('tester');
      await editor.getByRole('button', { name: 'Save', exact: true }).click();
      await expect(editor.getByText('Saved.', { exact: true })).toBeVisible();
      await page.getByRole('button', { name: 'SSH sessions' }).click();
      await page.getByRole('treeitem', { name: /Dup server/ }).dblclick();

      await page.getByRole('button', { name: 'Accept and connect' }).click();
      const first = page.locator('[data-tab-kind="ssh"]');
      await first.getByLabel('Password', { exact: true }).fill(PASSWORD);
      await first.getByLabel('Save', { exact: true }).check();
      await first.getByRole('button', { name: 'Continue' }).click();
      await expect.poll(() => visibleText(page, 'ssh'), { timeout: 20_000 }).toContain('welcome');
      expect(server.shellChannels()).toBe(1);

      await page.getByRole('tab', { name: /^tester@127\.0\.0\.1/ }).click({ button: 'right' });
      await page.getByRole('menuitem', { name: 'Rename tab' }).click();
      await page.getByRole('combobox').fill('Prod box');
      await expect(page.getByRole('option', { name: 'Rename to "Prod box"' })).toBeVisible();
      await page.keyboard.press('Enter');
      const named = page.getByRole('tab', { name: /^Prod box/ });
      await expect(named).toHaveCount(1);

      await named.click({ button: 'right' });
      await page.getByRole('menuitem', { name: 'Duplicate' }).click();
      await expect(page.locator('[data-tab-kind="ssh"]')).toHaveCount(2);
      await expect(named).toHaveCount(2);

      // A second connection, with no host key or password prompt.
      await expect.poll(() => server.shellChannels(), { timeout: 20_000 }).toBe(2);
      await expect
        .poll(() => visibleText(page, 'ssh'), { timeout: 20_000 })
        .toContain(`out:cd '/srv/it'\\''s here'`);
      await expect(page.getByRole('button', { name: 'Continue' })).toHaveCount(0);
      await expect(page.getByText('Unknown host')).toHaveCount(0);
    } finally {
      await app.close();
    }
  });
});
