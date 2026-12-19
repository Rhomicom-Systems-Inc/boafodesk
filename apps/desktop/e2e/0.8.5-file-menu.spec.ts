import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  _electron as electron,
  expect,
  test,
  type ElectronApplication,
  type Page,
} from '@playwright/test';
import { appDir } from './fixtures';

/**
 * 0.8.5 checks: files open from the File menu, from the app's command line
 * and from Open recent, and Save all writes every changed file. Run
 * `pnpm build` first. Open dialogs are replaced in main.
 */

const mod = process.platform === 'darwin' ? 'Meta' : 'Control';

let dir: string;

test.beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'boafodesk-file-menu-'));
});

test.afterEach(() => {
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

function launch(userData: string, files: string[] = []): Promise<ElectronApplication> {
  return electron.launch({ args: ['.', `--user-data-dir=${userData}`, ...files], cwd: appDir });
}

async function answerOpenDialog(app: ElectronApplication, paths: string[]): Promise<void> {
  await app.evaluate(({ dialog }, picked) => {
    dialog.showOpenDialog = (() =>
      Promise.resolve({ canceled: false, filePaths: picked })) as typeof dialog.showOpenDialog;
  }, paths);
}

/** Clicks the application menu item `id` as if in the first window. */
async function clickMenuItem(app: ElectronApplication, id: string): Promise<void> {
  await app.evaluate(({ BrowserWindow, Menu }, itemId) => {
    const item = Menu.getApplicationMenu()?.getMenuItemById(itemId);
    if (!item) throw new Error(`No menu item ${itemId}`);
    const win = BrowserWindow.getAllWindows()[0];
    (item.click as (event: unknown, win: unknown, contents: unknown) => void)(
      {},
      win,
      win?.webContents,
    );
  }, id);
}

/** The first window, once the workbench has drawn and listens for menu commands. */
async function readyWindow(app: ElectronApplication): Promise<Page> {
  const page = await app.firstWindow();
  await expect(page.getByRole('button', { name: /^Open file/ }).first()).toBeVisible();
  return page;
}

async function recentMenuLabels(app: ElectronApplication): Promise<string[]> {
  return app.evaluate(({ Menu }) => {
    const submenu = Menu.getApplicationMenu()?.getMenuItemById('open-recent')?.submenu;
    return (submenu?.items ?? [])
      .filter((item) => item.id?.startsWith('recent-') === true)
      .map((item) => item.label);
  });
}

test('File > Open file opens files as tabs and lists them in Open recent', async () => {
  const userData = join(dir, 'user');
  const notes = join(dir, 'notes.md');
  const todo = join(dir, 'todo.txt');
  writeFileSync(notes, '# Notes\n');
  writeFileSync(todo, 'buy milk\n');

  const app = await launch(userData);
  try {
    const page = await readyWindow(app);
    await answerOpenDialog(app, [notes, todo]);
    await clickMenuItem(app, 'open-file');
    await expect(page.getByRole('tab', { name: /^notes\.md/ })).toBeVisible();
    await expect(page.getByRole('tab', { name: /^todo\.txt/ })).toBeVisible();
    await expect.poll(() => recentMenuLabels(app)).toEqual([todo, notes]);

    // A plain text tab, so no editor can mark it changed and make closing ask first.
    const todoTab = page.getByRole('tab', { name: /^todo\.txt/ });
    await todoTab.click();
    await expect(todoTab).toHaveAttribute('aria-selected', 'true');
    await clickMenuItem(app, 'close-tab');
    await expect(todoTab).toHaveCount(0);

    await clickMenuItem(app, (await recentId(app, todo)) ?? 'missing');
    await expect(todoTab).toBeVisible();

    await clickMenuItem(app, 'clear-recent');
    await expect.poll(() => recentMenuLabels(app)).toEqual([]);
  } finally {
    await app.close();
  }
});

async function recentId(app: ElectronApplication, path: string): Promise<string | undefined> {
  return app.evaluate(({ Menu }, wanted) => {
    const submenu = Menu.getApplicationMenu()?.getMenuItemById('open-recent')?.submenu;
    return submenu?.items.find((item) => item.label === wanted)?.id;
  }, path);
}

test('a file named on the command line opens as a tab', async () => {
  const userData = join(dir, 'user');
  const readme = join(dir, 'readme.md');
  writeFileSync(readme, '# Read me\n');

  const app = await launch(userData, [readme, join(dir, 'missing.md')]);
  try {
    const page = await app.firstWindow();
    await expect(page.getByRole('tab', { name: /^readme\.md/ })).toBeVisible();
    await expect(page.getByRole('tab', { name: /^missing\.md/ })).toHaveCount(0);
  } finally {
    await app.close();
  }
});

test('a file URL on the command line opens as a tab, as Linux file managers pass it', async () => {
  const userData = join(dir, 'user');
  const notes = join(dir, 'my notes.md');
  writeFileSync(notes, '# Notes\n');

  const app = await launch(userData, [pathToFileURL(notes).href]);
  try {
    const page = await app.firstWindow();
    await expect(page.getByRole('tab', { name: /^my notes\.md/ })).toBeVisible();
  } finally {
    await app.close();
  }
});

test('File > Save all writes every changed file', async () => {
  const userData = join(dir, 'user');
  const first = join(dir, 'first.txt');
  const second = join(dir, 'second.txt');
  writeFileSync(first, 'one\n');
  writeFileSync(second, 'two\n');

  const app = await launch(userData);
  try {
    const page = await readyWindow(app);
    await answerOpenDialog(app, [first, second]);
    await clickMenuItem(app, 'open-file');
    for (const name of ['first.txt', 'second.txt']) {
      const tab = page.getByRole('tab', { name: new RegExp(`^${name.replace('.', '\\.')}`) });
      await tab.click();
      const editor = page.locator('.cm-content').filter({ visible: true }).first();
      await expect(tab).toHaveAttribute('aria-selected', 'true');
      await editor.click();
      await page.keyboard.press(`${mod}+End`);
      await page.keyboard.type('edited');
      await expect(tab.getByRole('img', { name: 'Unsaved changes' })).toBeVisible();
    }

    await clickMenuItem(app, 'save-all');
    await expect.poll(() => readFileSync(first, 'utf8')).toBe('one\nedited');
    await expect.poll(() => readFileSync(second, 'utf8')).toBe('two\nedited');
  } finally {
    await app.close();
  }
});

test('File > New submenu items and Connect to open the expected tabs and picker', async () => {
  const userData = join(dir, 'user');
  const app = await launch(userData);
  try {
    const page = await readyWindow(app);
    await clickMenuItem(app, 'new-markdown');
    await expect(page.locator('[data-tab-kind="markdown"]:visible')).toBeVisible();

    await clickMenuItem(app, 'new-code');
    await expect(page.locator('[data-tab-kind="code"]:visible .cm-content')).toBeVisible();

    await clickMenuItem(app, 'new-terminal');
    await expect(page.locator('[data-tab-kind="terminal"]:visible .xterm')).toBeVisible();

    await clickMenuItem(app, 'new-api-request');
    await expect(page.locator('[data-tab-kind="api-request"]:visible')).toBeVisible();

    await clickMenuItem(app, 'new-scanner');
    await expect(page.locator('[data-tab-kind="scanner"]:visible')).toBeVisible();

    await clickMenuItem(app, 'connect-to');
    await expect(
      page.getByRole('combobox', {
        name: 'Type an address, such as ssh://user@host or a host name',
      }),
    ).toBeVisible();
  } finally {
    await app.close();
  }
});
