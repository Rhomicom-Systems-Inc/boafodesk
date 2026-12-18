import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  _electron as electron,
  expect,
  test,
  type ElectronApplication,
  type Locator,
  type Page,
} from '@playwright/test';
import { appDir } from './fixtures';

/**
 * Right-click copy and paste in the Markdown editor, the code editor, a text
 * field and the terminal. Playwright cannot click a menu the OS draws, so the
 * app runs with BOAFODESK_E2E=1: main keeps each menu instead of showing it,
 * and the test picks an item by id or role through main. A role item runs the
 * same web contents command (copy, paste) the OS menu would. What this does
 * not cover: that the OS draws the menu, where it opens, and its labels.
 */

// The tests share the system clipboard, so they run one at a time.
test.describe.configure({ mode: 'serial' });

const mod = process.platform === 'darwin' ? 'Meta' : 'Control';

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

let userData: string;
let app: ElectronApplication;
let page: Page;

test.beforeEach(async () => {
  userData = await mkdtemp(join(tmpdir(), 'boafodesk-e2e-'));
  app = await electron.launch({
    args: ['.', `--user-data-dir=${userData}`],
    cwd: appDir,
    env: { ...process.env, BOAFODESK_E2E: '1' },
  });
  page = await app.firstWindow();
  await page.waitForLoadState('domcontentloaded');
  await expect(page.getByRole('button', { name: 'New Markdown tab' })).toBeVisible();
});

test.afterEach(async () => {
  await app.close();
  await rm(userData, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

/** Right-clicks `target` and waits until main holds the menu. Returns its items. */
async function rightClick(target: Locator): Promise<MenuEntry[]> {
  await target.click({ button: 'right' });
  let items: MenuEntry[] | null = null;
  await expect
    .poll(async () => {
      items = await app.evaluate(() =>
        (globalThis as unknown as { boafodeskE2eMenus: MenuDriver }).boafodeskE2eMenus.open(),
      );
      return items !== null;
    })
    .toBe(true);
  return items ?? [];
}

async function choose(key: string): Promise<void> {
  const chosen = await app.evaluate(
    (_electron, wanted) =>
      (globalThis as unknown as { boafodeskE2eMenus: MenuDriver }).boafodeskE2eMenus.choose(wanted),
    key,
  );
  expect(chosen).toBe(true);
}

function setClipboard(text: string): Promise<void> {
  return app.evaluate(({ clipboard }, value) => clipboard.writeText(value), text);
}

function readClipboard(): Promise<string> {
  return app.evaluate(({ clipboard }) => clipboard.readText());
}

function roles(items: MenuEntry[]): string[] {
  return items.flatMap((item) => (item.role ? [item.role] : []));
}

test('copy and paste in the Markdown editor', async () => {
  await page.getByRole('button', { name: 'New Markdown tab' }).click();
  const editor = page.locator('[data-tab-kind="markdown"] .ProseMirror').first();
  await editor.click();
  await page.keyboard.type('alpha beta');
  await page.keyboard.press(`${mod}+a`);

  const line = editor.getByText('alpha beta');
  const items = await rightClick(line);
  expect(roles(items)).toEqual(['cut', 'copy', 'paste', 'selectAll']);
  await choose('copy');
  await expect.poll(readClipboard).toBe('alpha beta');

  await setClipboard('pasted-md');
  await page.keyboard.press(`${mod}+a`);
  await rightClick(line);
  await choose('paste');
  await expect(editor).toHaveText('pasted-md');
});

test('copy and paste in the code editor', async () => {
  await page.getByRole('button', { name: 'New code tab' }).click();
  const content = page.locator('[data-tab-kind="code"] .cm-content').first();
  await content.click();
  await page.keyboard.type('const answer = 42;');
  await page.keyboard.press(`${mod}+a`);

  const line = content.locator('.cm-line').first();
  await rightClick(line);
  await choose('copy');
  await expect.poll(readClipboard).toBe('const answer = 42;');

  await setClipboard('let pasted = 1;');
  await page.keyboard.press(`${mod}+a`);
  await rightClick(line);
  await choose('paste');
  await expect(content).toHaveText('let pasted = 1;');
});

test('copy and paste in a text field', async () => {
  await page.locator('body').focus();
  await page.keyboard.press(`${mod}+Shift+p`);
  const field = page.locator('.kd-quickpick-input');
  await expect(field).toBeFocused();
  await page.keyboard.type('field text');
  await page.keyboard.press(`${mod}+a`);

  const items = await rightClick(field);
  expect(roles(items)).toEqual(['cut', 'copy', 'paste', 'selectAll']);
  await choose('copy');
  await expect.poll(readClipboard).toBe('field text');

  await setClipboard('pasted field');
  await page.keyboard.press(`${mod}+a`);
  await rightClick(field);
  await choose('paste');
  await expect(field).toHaveValue('pasted field');
});

test('copy and paste in the terminal', async () => {
  // The test reads terminal text from the DOM, so keep xterm on its DOM renderer.
  await page.evaluate(() =>
    (
      window as unknown as {
        boafodesk: { invoke(channel: string, request: unknown): Promise<void> };
      }
    ).boafodesk.invoke('settings:set', { key: 'terminal.gpuRendering', value: false }),
  );
  await page.reload();
  await page.getByRole('button', { name: 'New Terminal' }).click();
  const terminal = page.locator('[data-tab-kind="terminal"] .xterm').first();
  const rows = page.locator('[data-tab-kind="terminal"] .xterm-rows').first();
  const screen = page.locator('[data-tab-kind="terminal"] .xterm-screen').first();
  // Keys typed before the shell draws its prompt can be lost (PowerShell drops them).
  await expect
    .poll(async () => ((await rows.textContent()) ?? '').trim(), { timeout: 20_000 })
    .not.toBe('');
  await terminal.click();
  await page.keyboard.type('echo kd-menu-marker');
  await page.keyboard.press('Enter');
  await expect(rows).toContainText(/kd-menu-marker[\s\S]*kd-menu-marker/, { timeout: 20_000 });

  const first = await rightClick(screen);
  expect(first.map((item) => item.id)).toEqual([
    'terminal.copy',
    'terminal.paste',
    'terminal.selectAll',
    'terminal.clear',
  ]);
  await choose('terminal.selectAll');

  // A right-click inside the selection keeps it.
  const second = await rightClick(screen);
  expect(second.find((item) => item.id === 'terminal.copy')?.enabled).toBe(true);
  await choose('copy');
  await expect.poll(readClipboard).toContain('kd-menu-marker');

  await setClipboard('echo kd-pasted');
  await rightClick(screen);
  await choose('paste');
  await page.keyboard.press('Enter');
  // Once as typed and once as the output.
  await expect(rows).toContainText(/kd-pasted[\s\S]*kd-pasted/, { timeout: 20_000 });
});

test('XML tree selects row 0 on open and copies path and serialized XML via toolbar, context menu and shortcut', async () => {
  const xmlPath = join(userData, 'sample.xml');
  await writeFile(xmlPath, '<root id="1"><item code="a">hello</item></root>', 'utf8');
  const xmlApp = await electron.launch({
    args: ['.', `--user-data-dir=${join(userData, 'xml')}`, xmlPath],
    cwd: appDir,
    env: { ...process.env, BOAFODESK_E2E: '1' },
  });
  try {
    const xmlPage = await xmlApp.firstWindow();
    await xmlPage.waitForLoadState('domcontentloaded');
    const codeTab = xmlPage.locator('[data-tab-kind="code"]:visible');
    await expect(codeTab.locator('.cm-content')).toBeVisible();
    await codeTab.getByRole('button', { name: 'Tree', exact: true }).click();
    const treePane = xmlPage.locator('[data-tab-kind="tree"]:visible');
    await expect(treePane).toBeVisible();

    const firstRow = treePane.locator('[role="treeitem"]').first();
    await expect(firstRow).toHaveAttribute('aria-selected', 'true');

    const copyPathBtn = treePane.getByRole('button', { name: 'Copy path' });
    const copyValueBtn = treePane.getByRole('button', { name: 'Copy value' });
    await expect(copyPathBtn).toBeEnabled();
    await expect(copyValueBtn).toBeEnabled();

    const readXmlClipboard = () => xmlApp.evaluate(({ clipboard }) => clipboard.readText());
    await copyPathBtn.click();
    await expect.poll(readXmlClipboard).toBe('/root');

    await copyValueBtn.click();
    await expect
      .poll(readXmlClipboard)
      .toBe('<root id="1">\n  <item code="a">hello</item>\n</root>');

    const itemRow = treePane
      .locator('[role="treeitem"]')
      .filter({ has: xmlPage.locator('.kd-tree-tag', { hasText: /^item$/ }) })
      .first();
    await itemRow.click({ button: 'right' });
    let items: MenuEntry[] = [];
    await expect
      .poll(async () => {
        const opened = await xmlApp.evaluate(() =>
          (globalThis as unknown as { boafodeskE2eMenus: MenuDriver }).boafodeskE2eMenus.open(),
        );
        if (opened === null) return false;
        items = opened;
        return true;
      })
      .toBe(true);
    expect(items.map((entry) => entry.id).filter(Boolean)).toEqual([
      'tree.copyPath',
      'tree.copyValue',
      'tree.goToSource',
      'tree.expandAll',
      'tree.collapseAll',
    ]);
    await expect
      .poll(() =>
        xmlApp.evaluate(() =>
          (globalThis as unknown as { boafodeskE2eMenus: MenuDriver }).boafodeskE2eMenus.choose(
            'tree.copyPath',
          ),
        ),
      )
      .toBe(true);
    await expect.poll(readXmlClipboard).toBe('/root/item');

    await itemRow.click({ button: 'right' });
    await expect
      .poll(async () => {
        const opened = await xmlApp.evaluate(() =>
          (globalThis as unknown as { boafodeskE2eMenus: MenuDriver }).boafodeskE2eMenus.open(),
        );
        return opened !== null;
      })
      .toBe(true);
    await expect
      .poll(() =>
        xmlApp.evaluate(() =>
          (globalThis as unknown as { boafodeskE2eMenus: MenuDriver }).boafodeskE2eMenus.choose(
            'tree.copyValue',
          ),
        ),
      )
      .toBe(true);
    await expect.poll(readXmlClipboard).toBe('<item code="a">hello</item>');

    await xmlApp.evaluate(({ clipboard }) => clipboard.writeText('reset'));
    const treeEl = treePane.locator('[role="tree"]');
    await treeEl.focus();
    await xmlPage.keyboard.press(`${mod}+c`);
    await expect.poll(readXmlClipboard).toBe('<item code="a">hello</item>');
  } finally {
    await xmlApp.close();
  }
});
