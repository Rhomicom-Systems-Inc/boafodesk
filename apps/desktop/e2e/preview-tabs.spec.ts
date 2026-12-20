import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { _electron as electron, type ElectronApplication, type Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { encryptedDocument } from './viewer-fixtures/pdf-fixtures';

/** Files opened from the file tree share one tab until that tab is kept open. */

const appDir = resolve(__dirname, '..');

let root: string;
let app: ElectronApplication;
let page: Page;

const treeItem = (name: string) => page.getByRole('treeitem', { name, exact: true });
const tab = (name: string) => page.locator('.kd-dock .kd-tab').filter({ hasText: name });

/** File tabs in strip order, with a * after the shared one. */
const fileTabs = () =>
  page
    .locator('.kd-dock .kd-tab')
    .evaluateAll((tabs) =>
      tabs
        .map(
          (el) =>
            (el.querySelector('.kd-tab-title')?.textContent ?? '') +
            (el.classList.contains('kd-tab-preview') ? '*' : ''),
        )
        .filter((title) => /\.(md|ts|json|pdf)/.test(title)),
    );
const expectFileTabs = (...titles: string[]) => expect.poll(fileTabs).toEqual(titles);

async function launch(userData: string): Promise<void> {
  app = await electron.launch({
    args: ['.', `--user-data-dir=${userData}`],
    cwd: appDir,
    // Main holds each right-click menu for the test instead of showing it.
    env: { ...process.env, BOAFODESK_E2E: '1' },
  });
  page = await app.firstWindow();
  await page.waitForLoadState('domcontentloaded');
}

test.beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'bd-preview-'));
  const project = join(root, 'proj');
  const userData = join(root, 'user-data');
  mkdirSync(project);
  mkdirSync(userData);
  // Markdown that the editor would write differently, to show that opening it changes nothing.
  writeFileSync(join(project, 'one.md'), '# One\n\n* a\n* b\n\nSetext\n======\n');
  writeFileSync(
    join(project, 'two.md'),
    '# Two\n\n- [ ] task\n\n| a | b |\n|---|:-:|\n| 1 | 2 |\n',
  );
  writeFileSync(join(project, 'code.ts'), 'export const answer = 42;\n');
  writeFileSync(join(project, 'data.json'), '{"a": [1, 2]}\n');
  writeFileSync(join(project, 'locked.pdf'), encryptedDocument('a-test-value'));
  await launch(userData);
  await expect(page.locator('.kd-dock').getByRole('tab')).toHaveCount(1);
  await app.evaluate(({ dialog }, folder) => {
    dialog.showOpenDialog = (async () => ({
      canceled: false,
      filePaths: [folder],
    })) as typeof dialog.showOpenDialog;
  }, project);
  await page.getByRole('button', { name: 'Add folder' }).first().click();
  await treeItem('proj').click();
  await expect(treeItem('one.md')).toBeVisible();
});

test.afterEach(async () => {
  await app.close();
  rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

test('clicks in the file tree reuse one tab until it is kept open', async () => {
  for (const name of ['one.md', 'code.ts', 'data.json', 'two.md']) {
    await treeItem(name).click();
    await expectFileTabs(`${name}*`);
  }
  await expect(page.locator('.kd-dock').getByRole('heading', { name: 'Two' })).toBeVisible();
  // Long enough for the editor to settle, which must not count as an edit.
  await page.waitForTimeout(1000);
  await expectFileTabs('two.md*');

  const described = page.locator('.kd-dock [role="tab"][aria-description]');
  await expect(described).toHaveAttribute('aria-description', 'Reused for the next file');

  // A double-click on the tab keeps it.
  await tab('two.md').dblclick();
  await expectFileTabs('two.md');
  await expect(described).toHaveCount(0);
  await treeItem('one.md').click();
  await expectFileTabs('two.md', 'one.md*');

  // So does its menu.
  await tab('one.md').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Keep open' }).click();
  await expectFileTabs('two.md', 'one.md');

  // So does an edit.
  await treeItem('code.ts').click();
  await expectFileTabs('two.md', 'one.md', 'code.ts*');
  await page.locator('.cm-content').click();
  await page.keyboard.type('// ');
  await expectFileTabs('two.md', 'one.md', 'code.ts');

  // A double-click in the tree opens a file for good.
  await treeItem('data.json').dblclick();
  await expectFileTabs('two.md', 'one.md', 'code.ts', 'data.json');
});

test('arrow keys show each file and keep the focus in the tree', async () => {
  const steps = [
    ['code.ts', '.cm-content'],
    ['data.json', '.cm-content'],
    // Its password field must not take the focus.
    ['locked.pdf', 'input[type="password"]'],
    ['one.md', 'h1'],
    ['two.md', 'h1'],
  ] as const;
  for (const [name, content] of steps) {
    await page.keyboard.press('ArrowDown');
    await expect(treeItem(name)).toBeFocused();
    await expectFileTabs(`${name}*`);
    await expect(page.locator('.kd-dock').locator(content).first()).toBeVisible();
    // Long enough for a viewer that takes the focus late.
    await page.waitForTimeout(400);
    await expect(treeItem(name)).toBeFocused();
  }
  // Enter goes into the file shown.
  await page.keyboard.press('Enter');
  await expect(page.locator('.kd-dock [contenteditable="true"]').first()).toBeFocused();
  await expectFileTabs('two.md*');

  // A file open in a tab of its own shows there, also without the focus.
  await tab('two.md').dblclick();
  await treeItem('one.md').click();
  await expectFileTabs('two.md', 'one.md*');
  await treeItem('one.md').focus();
  await page.keyboard.press('ArrowDown');
  await expect(page.locator('.kd-dock [role="tab"][aria-selected="true"]')).toContainText('two.md');
  await page.waitForTimeout(400);
  await expect(treeItem('two.md')).toBeFocused();
  await expectFileTabs('two.md', 'one.md*');
});

test('the tree menu opens a new tab, and a restart keeps the shared tab shared', async () => {
  await treeItem('one.md').click();
  await expectFileTabs('one.md*');
  await treeItem('code.ts').click({ button: 'right' });
  await expect
    .poll(() =>
      app.evaluate(() => {
        const { boafodeskE2eMenus: menus } = globalThis as unknown as {
          boafodeskE2eMenus: { open(): unknown[] | null; choose(id: string): boolean };
        };
        return menus.open() !== null && menus.choose('files.openInNewTab');
      }),
    )
    .toBe(true);
  await expectFileTabs('one.md*', 'code.ts');

  // Give the session file its delay, then restore it.
  await page.waitForTimeout(800);
  await page.reload();
  await expectFileTabs('one.md*', 'code.ts');
  await treeItem('proj').click();
  await treeItem('two.md').click();
  await expectFileTabs('two.md*', 'code.ts');
});

test('dragging the shared tab along the strip keeps it', async () => {
  await treeItem('one.md').dblclick();
  await treeItem('two.md').click();
  await expectFileTabs('one.md', 'two.md*');
  await tab('two.md').dragTo(tab('one.md'), { targetPosition: { x: 4, y: 8 } });
  await expectFileTabs('two.md', 'one.md');
});

test('with the setting off every file opens in its own tab', async () => {
  await treeItem('one.md').click();
  await expectFileTabs('one.md*');
  await page.evaluate(() =>
    (
      window as unknown as {
        boafodesk: { invoke(channel: string, request: unknown): Promise<unknown> };
      }
    ).boafodesk.invoke('settings:set', { key: 'workspace.tabs.preview', value: false }),
  );
  await expectFileTabs('one.md');
  await treeItem('two.md').click();
  await expectFileTabs('one.md', 'two.md');
});
