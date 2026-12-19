import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import AxeBuilder from '@axe-core/playwright';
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
import { openFromNewMenu, wcagTags } from './fixtures';

/**
 * M4.6 tabs and windows in the built app: a wrapping tab strip with an All
 * tabs list, one pty resize per row change, one confirmation for a bulk
 * close, and merging every window into one.
 */

const appDir = resolve(__dirname, '..');

interface BoafodeskWindow {
  boafodesk: {
    windowId: number;
    invoke(channel: string, request?: unknown): Promise<unknown>;
  };
}

let root: string;
let userData: string;

test.beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'boafodesk-m4.6-'));
  userData = join(root, 'user-data');
  mkdirSync(userData);
});

test.afterEach(() => {
  rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

function invoke(page: Page, channel: string, request?: unknown): Promise<unknown> {
  return page.evaluate(
    ({ channel: name, request: body }) =>
      (window as unknown as BoafodeskWindow).boafodesk.invoke(name, body),
    { channel, request },
  );
}

function windowIdOf(page: Page): Promise<number> {
  return page.evaluate(() => (window as unknown as BoafodeskWindow).boafodesk.windowId);
}

async function launch(): Promise<{ app: ElectronApplication; page: Page }> {
  const app = await electron.launch({ args: ['.', `--user-data-dir=${userData}`], cwd: appDir });
  const page = await app.firstWindow();
  await page.waitForLoadState('domcontentloaded');
  // The first start opens a Speed tab once. Reloading before it is open loses it.
  await expect(page.locator('.kd-dock').getByRole('tab')).toHaveCount(1);
  // Terminal text is read from the DOM renderer's rows.
  await invoke(page, 'settings:set', { key: 'terminal.gpuRendering', value: false });
  await page.reload();
  await page.waitForLoadState('domcontentloaded');
  return { app, page };
}

/**
 * Adds text tabs to `page`'s window. The text kind has no New button, so a
 * helper window sends the tabs over and then closes.
 */
async function addTextTabs(
  app: ElectronApplication,
  page: Page,
  titles: readonly string[],
): Promise<void> {
  const target = await windowIdOf(page);
  const helperPromise = app.waitForEvent('window');
  await invoke(page, 'window:create', {});
  const helper = await helperPromise;
  await helper.waitForLoadState('domcontentloaded');
  await helper.evaluate(
    async ({ tabTitles, targetWindowId }) => {
      const api = (window as unknown as BoafodeskWindow).boafodesk;
      for (const title of tabTitles) {
        await api.invoke('tab:transfer', {
          tab: {
            id: crypto.randomUUID(),
            kind: 'text',
            title,
            state: { bufferId: crypto.randomUUID() },
          },
          targetWindowId,
        });
      }
    },
    { tabTitles: titles, targetWindowId: target },
  );
  await helper.close();
  await expect(page.getByRole('tab', { name: new RegExp(`^${titles.at(-1)}`) })).toBeVisible();
}

/** The workbench's tabs, without the sidebar's. */
const dockTabs = (page: Page) => page.locator('.kd-dock').getByRole('tab');

const tabNamed = (page: Page, title: string) =>
  page.getByRole('tab', { name: new RegExp(`^${title}\\b`) });

/** Types into the text tab titled `title`, so it has unsaved changes. */
async function makeDirty(page: Page, title: string, text: string): Promise<void> {
  const tab = tabNamed(page, title);
  await tab.click();
  // Look for the editor only once the switch has happened, or the locator can
  // pick the previous tab's editor just before it is hidden.
  await expect(tab).toHaveClass(/dv-active-tab/);
  const editor = page
    .locator('[data-tab-kind="text"]:visible')
    .getByRole('textbox', { name: 'Text editor' });
  await expect(editor).toBeEnabled();
  await editor.fill(text);
  await expect(tabNamed(page, title).getByRole('img', { name: 'Unsaved changes' })).toBeVisible();
}

/** Height of the first group's tab strip, in CSS pixels. */
function headerHeight(page: Page): Promise<number> {
  return page
    .locator('.dv-tabs-and-actions-container')
    .first()
    .evaluate((el) => el.getBoundingClientRect().height);
}

/** Counts pty:resize calls in main by wrapping the channel's handler. */
async function countResizes(app: ElectronApplication): Promise<void> {
  await app.evaluate(({ ipcMain }) => {
    const handlers = (ipcMain as unknown as { _invokeHandlers?: Map<string, unknown> })
      ._invokeHandlers;
    const original = handlers?.get('pty:resize') as
      ((event: unknown, ...args: unknown[]) => unknown) | undefined;
    if (!handlers || !original) throw new Error('Cannot find the pty:resize handler');
    const seen: unknown[] = [];
    (globalThis as unknown as { ptyResizes: unknown[] }).ptyResizes = seen;
    handlers.set('pty:resize', (event: unknown, ...args: unknown[]) => {
      seen.push(args[0]);
      return original(event, ...args);
    });
  });
}

function resizes(app: ElectronApplication): Promise<unknown[]> {
  return app.evaluate(() => (globalThis as unknown as { ptyResizes: unknown[] }).ptyResizes);
}

function terminalText(page: Page): Promise<string> {
  return page
    .locator('[data-tab-kind="terminal"] .xterm-rows')
    .first()
    .evaluate((el) => (el.textContent ?? '').replace(/\u00a0/g, ' '));
}

/** The terminal tab. Shells may set their own title, so find it by its badge. */
const terminalTab = (page: Page) =>
  page.getByRole('tab').filter({ has: page.locator('[data-badge=">_"]') });

async function runInTerminal(page: Page, command: string): Promise<void> {
  // Keys typed before the shell draws its prompt can be lost (PowerShell drops them).
  await expect
    .poll(async () => (await terminalText(page)).trim(), { timeout: 20_000 })
    .not.toBe('');
  await page.locator('[data-tab-kind="terminal"] .xterm').first().click();
  await page.keyboard.type(command);
  await page.keyboard.press('Enter');
}

/** Records dialog.showMessageBox calls in main and answers with `response`. */
async function stubMessageBox(app: ElectronApplication, response: number): Promise<void> {
  await app.evaluate(({ dialog }, answer) => {
    const seen: unknown[] = [];
    (globalThis as unknown as { messageBoxes: unknown[] }).messageBoxes = seen;
    dialog.showMessageBox = (async (...args: unknown[]) => {
      seen.push(args.length > 1 ? args[1] : args[0]);
      return { response: answer, checkboxChecked: false };
    }) as typeof dialog.showMessageBox;
  }, response);
}

interface MessageBox {
  message: string;
  detail?: string;
  buttons: string[];
}

function messageBoxes(app: ElectronApplication): Promise<MessageBox[]> {
  return app.evaluate(() => (globalThis as unknown as { messageBoxes: MessageBox[] }).messageBoxes);
}

test('60 tabs stay within three rows and every one is in the All tabs list', async () => {
  test.setTimeout(120_000);
  const { app, page } = await launch();
  try {
    const titles = Array.from({ length: 60 }, (_, i) => `Tab${i + 1}`);
    await addTextTabs(app, page, titles);
    // The first start also opens a Speed tab.
    await expect(dockTabs(page)).toHaveCount(61);

    const tabHeight = await page
      .locator('.dv-tab')
      .first()
      .evaluate((el) => el.getBoundingClientRect().height);
    const height = await headerHeight(page);
    expect(height).toBeGreaterThan(tabHeight * 1.5);
    expect(height).toBeLessThanOrEqual(tabHeight * 3 + 1);

    // Tabs past the third row scroll inside the strip; the list reaches them all.
    const shown = await page
      .locator('.dv-tabs-container')
      .first()
      .evaluate((strip) => {
        const box = strip.getBoundingClientRect();
        return [...strip.querySelectorAll('.dv-tab')].filter((tab) => {
          const r = tab.getBoundingClientRect();
          return r.top >= box.top - 1 && r.bottom <= box.bottom + 1;
        }).length;
      });
    console.log(`[m4.6] strip ${height}px, tab ${tabHeight}px, ${shown} of 61 tabs in view`);

    const allTabs = page.getByRole('button', { name: 'All tabs' });
    await allTabs.click();
    const menu = page.getByRole('menu', { name: 'All tabs in this group' });
    await expect(menu.getByRole('menuitem')).toHaveCount(61);
    const results = await new AxeBuilder({ page })
      .withTags(wcagTags)
      // The default mode opens a blank page to finish the run, which Electron cannot do.
      .setLegacyMode(true)
      .analyze();
    expect(results.violations).toEqual([]);

    // Keyboard: the list opens on the active tab, the last one; Home and Enter pick the first.
    await expect(menu.getByRole('menuitem', { name: 'Tab60' })).toBeFocused();
    await page.keyboard.press('Home');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await expect(menu).toHaveCount(0);
    await expect(tabNamed(page, 'Tab1')).toHaveAttribute('aria-selected', 'true');

    // Turning wrapping off goes back to one row, live.
    await invoke(page, 'settings:set', { key: 'workspace.tabs.wrap', value: false });
    await expect.poll(() => headerHeight(page)).toBeLessThanOrEqual(tabHeight + 1);
  } finally {
    await app.close();
  }
});

test('a terminal keeps its output and gets one resize per row change', async () => {
  test.setTimeout(120_000);
  const { app, page } = await launch();
  try {
    await openFromNewMenu(page, 'Terminal');
    await expect(page.locator('[data-tab-kind="terminal"] .xterm')).toBeVisible();
    await runInTerminal(page, 'echo marker-$((6*7))');
    await expect.poll(() => terminalText(page), { timeout: 20_000 }).toContain('marker-42');
    // Let the first fit settle before counting.
    await page.waitForTimeout(500);
    await countResizes(app);

    // Add tabs until the strip wraps onto a second row.
    const oneRow = await headerHeight(page);
    let added = 0;
    while ((await headerHeight(page)) <= oneRow + 1) {
      added += 1;
      expect(added).toBeLessThan(60);
      await addTextTabs(app, page, [`Wide tab title ${added}`]);
    }
    await terminalTab(page).click();
    await page.waitForTimeout(500);
    const afterWrap = await resizes(app);
    console.log(`[m4.6] wrapped after ${added} tabs; resizes: ${JSON.stringify(afterWrap)}`);
    expect(afterWrap).toHaveLength(1);

    // Back to one row: one more resize.
    await invoke(page, 'settings:set', { key: 'workspace.tabs.wrap', value: false });
    await expect.poll(() => headerHeight(page)).toBeLessThanOrEqual(oneRow + 1);
    await page.waitForTimeout(500);
    expect(await resizes(app)).toHaveLength(2);

    await expect.poll(() => terminalText(page)).toContain('marker-42');
    await runInTerminal(page, 'echo after-$((7*7))');
    await expect.poll(() => terminalText(page), { timeout: 10_000 }).toContain('after-49');
  } finally {
    await app.close();
  }
});

test.describe('bulk close', () => {
  const PASSWORD = 'e2e-Pa55word-4d1b9e';
  let server: TestServer;

  test.beforeEach(async () => {
    const sftpRoot = join(root, 'sftp');
    mkdirSync(sftpRoot);
    server = await startTestServer({ users: { tester: { password: PASSWORD } }, sftpRoot });
  });

  test.afterEach(async () => {
    await server.close();
  });

  test('Close to the right shows one dialog listing unsaved tabs and a live SSH session', async () => {
    test.setTimeout(120_000);
    const { app, page } = await launch();
    try {
      await addTextTabs(app, page, ['Anchor', 'Draft one', 'Draft two']);
      await makeDirty(page, 'Draft one', 'first unsaved text');
      await makeDirty(page, 'Draft two', 'second unsaved text');

      // Quick connect opens the SSH tab at the end of the strip.
      await openFromNewMenu(page, 'SSH quick connect...');
      await page.keyboard.type(`tester@127.0.0.1:${server.port}`);
      await expect(page.getByText(`Connect to tester@127.0.0.1:${server.port}`)).toBeVisible();
      await page.keyboard.press('Enter');
      const ssh = page.locator('[data-tab-kind="ssh"]');
      await page.getByRole('button', { name: 'Accept and connect' }).click();
      await ssh.getByLabel('Password', { exact: true }).fill(PASSWORD);
      await ssh.getByRole('button', { name: 'Continue' }).click();
      await expect
        .poll(
          () =>
            page
              .locator('[data-tab-kind="ssh"] .xterm-rows')
              .first()
              .evaluate((el) => el.textContent ?? ''),
          { timeout: 20_000 },
        )
        .toContain('welcome');

      await stubMessageBox(app, 2);
      // Keyboard path: Shift+F10 on the tab opens its menu.
      await tabNamed(page, 'Anchor').focus();
      await page.keyboard.press('Shift+F10');
      await page.getByRole('menuitem', { name: 'Close to the right' }).click();

      await expect.poll(() => messageBoxes(app).then((boxes) => boxes.length)).toBe(1);
      const [box] = await messageBoxes(app);
      expect(box?.buttons).toEqual(['Save all and close', 'Close without saving', 'Cancel']);
      expect(box?.detail).toContain('Draft one has unsaved changes');
      expect(box?.detail).toContain('Draft two has unsaved changes');
      expect(box?.detail).toMatch(/The SSH session .* is connected/);
      // Cancel kept every tab: Speed, Anchor, the two drafts and SSH.
      await expect(dockTabs(page)).toHaveCount(5);

      await stubMessageBox(app, 1);
      await tabNamed(page, 'Anchor').click({ button: 'right' });
      await page.getByRole('menuitem', { name: 'Close to the right' }).click();
      await expect(dockTabs(page)).toHaveCount(2);
      expect(await messageBoxes(app)).toHaveLength(1);
    } finally {
      await app.close();
    }
  });
});

test('merging three windows keeps a terminal and an unsaved tab, and survives a restart', async () => {
  test.setTimeout(180_000);
  let { app, page } = await launch();
  try {
    await addTextTabs(app, page, ['Home tab']);
    const homeId = await windowIdOf(page);

    // Second window: a terminal with output.
    const secondPromise = app.waitForEvent('window');
    await invoke(page, 'window:create', {});
    const second = await secondPromise;
    await second.waitForLoadState('domcontentloaded');
    await openFromNewMenu(second, 'Terminal');
    await expect(second.locator('[data-tab-kind="terminal"] .xterm')).toBeVisible();
    await runInTerminal(second, 'echo merge-$((5*5))');
    await expect.poll(() => terminalText(second), { timeout: 20_000 }).toContain('merge-25');

    // Third window: an unsaved text tab.
    const thirdPromise = app.waitForEvent('window');
    await invoke(page, 'window:create', {
      tabs: [
        {
          id: 'merge-text',
          kind: 'text',
          title: 'Unsaved note',
          state: { bufferId: 'merge-text-buffer' },
        },
      ],
    });
    const third = await thirdPromise;
    await third.waitForLoadState('domcontentloaded');
    await expect(tabNamed(third, 'Unsaved note')).toBeVisible();
    await makeDirty(third, 'Unsaved note', 'text that must survive the merge');
    expect(app.windows()).toHaveLength(3);

    await tabNamed(page, 'Home tab').click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Merge all windows' }).click();
    await expect.poll(() => app.windows().length, { timeout: 30_000 }).toBe(1);
    await expect(page.locator('.kd-status-message')).toContainText('Merged 2 windows');

    // Speed (opened on first start), Home tab, the terminal and the note.
    await expect(dockTabs(page)).toHaveCount(4);
    await terminalTab(page).click();
    await expect.poll(() => terminalText(page), { timeout: 20_000 }).toContain('merge-25');
    await tabNamed(page, 'Unsaved note').click();
    await expect(page.getByRole('textbox', { name: 'Text editor' })).toHaveValue(
      'text that must survive the merge',
    );

    await expect
      .poll(() => {
        const file = JSON.parse(readFileSync(join(userData, 'session.json'), 'utf8')) as {
          windows: unknown[];
        };
        return file.windows.length;
      })
      .toBe(1);
    expect(await windowIdOf(page)).toBe(homeId);

    await app.close();
    ({ app, page } = await (async () => {
      const relaunched = await electron.launch({
        args: ['.', `--user-data-dir=${userData}`],
        cwd: appDir,
      });
      const first = await relaunched.firstWindow();
      await first.waitForLoadState('domcontentloaded');
      return { app: relaunched, page: first };
    })());
    await expect.poll(() => app.windows().length, { timeout: 20_000 }).toBe(1);
    await expect(dockTabs(page)).toHaveCount(4);
    await tabNamed(page, 'Unsaved note').click();
    await expect(page.getByRole('textbox', { name: 'Text editor' })).toHaveValue(
      'text that must survive the merge',
    );
  } finally {
    await app.close();
  }
});

test('clicking a terminal tab header focuses and sharpens the terminal immediately without clicking inside it', async () => {
  test.setTimeout(120_000);
  const { app, page } = await launch();
  try {
    await openFromNewMenu(page, 'Terminal');
    const xterm = page.locator('[data-tab-kind="terminal"] .xterm');
    const helper = page.locator('[data-tab-kind="terminal"] .xterm-helper-textarea');
    await expect(xterm).toBeVisible();
    await expect.poll(() => terminalText(page), { timeout: 20_000 }).not.toBe('');

    // Switch away to a text tab so the terminal panel sits hidden behind Dockview's overlay.
    await addTextTabs(app, page, ['Note']);
    await expect(helper).not.toBeFocused();

    // Switch back via the tab header alone (without clicking inside .xterm) and type immediately.
    await terminalTab(page).click();
    await expect(helper).toBeFocused();
    await expect(xterm).toHaveClass(/\bfocus\b/);
    await page.keyboard.type('echo tab-click-$((3*7))');
    await page.keyboard.press('Enter');
    await expect.poll(() => terminalText(page), { timeout: 20_000 }).toContain('tab-click-21');

    // Move focus out to a workbench control, then click the already-active terminal tab header.
    const filesButton = page.getByRole('button', { name: 'Files' }).first();
    await filesButton.focus();
    await expect(filesButton).toBeFocused();
    await expect(helper).not.toBeFocused();
    await terminalTab(page).click();
    await expect(helper).toBeFocused();
    await expect(xterm).toHaveClass(/\bfocus\b/);

    // Focusing [role="tab"] directly and pressing Shift+F10 still opens the tab menu.
    const tab = terminalTab(page);
    await tab.focus();
    await page.keyboard.press('Shift+F10');
    await expect(page.getByRole('menu', { name: 'Tab actions' })).toBeVisible();
    await page.keyboard.press('Escape');
  } finally {
    await app.close();
  }
});

test('overflow tabs dropdown renders an opaque/frosted menu surface with right-aligned rows', async () => {
  test.setTimeout(120_000);
  const { app, page } = await launch();
  try {
    await invoke(page, 'settings:set', { key: 'workspace.tabs.wrap', value: false });
    await invoke(page, 'settings:set', { key: 'ui.theme', value: 'dusk-glass' });
    await invoke(page, 'settings:set', { key: 'ui.transparency', value: 50 });
    await page.setViewportSize({ width: 900, height: 640 });

    const titles = Array.from({ length: 14 }, (_, i) => `Overflow Tab ${i + 1}`);
    await addTextTabs(app, page, titles);
    await expect(dockTabs(page)).toHaveCount(15);

    const trigger = page.locator('.dv-tabs-overflow-dropdown-default').first();
    await expect(trigger).toBeVisible();
    await trigger.click();

    const dropdown = page.locator('.dv-tabs-overflow-container').first();
    await expect(dropdown).toBeVisible();

    const metrics = await dropdown.evaluate((el) => {
      const parseAlpha = (value: string): number => {
        const slash = value.match(/\/\s*([\d.]+)(%?)\s*\)/);
        if (slash) {
          const num = Number.parseFloat(slash[1]!);
          return slash[2] === '%' ? num / 100 : num;
        }
        const rgba = value.match(/^rgba\([^,]+,[^,]+,[^,]+,\s*([\d.]+)\s*\)$/);
        if (rgba) return Number.parseFloat(rgba[1]!);
        if (/^rgb\(/.test(value)) return 1;
        if (value === 'transparent') return 0;
        return 0;
      };
      const style = getComputedStyle(el);
      const closeRights = [...el.querySelectorAll<HTMLElement>('.kd-tab-close-btn')].map((btn) =>
        Math.round(btn.getBoundingClientRect().right),
      );
      return {
        bgAlpha: parseAlpha(style.backgroundColor),
        borderAlpha: parseAlpha(style.borderTopColor),
        borderWidth: style.borderTopWidth,
        boxShadow: style.boxShadow,
        scrollWidth: el.scrollWidth,
        clientWidth: el.clientWidth,
        closeRights,
      };
    });

    expect(metrics.bgAlpha).toBeGreaterThanOrEqual(0.85);
    expect(metrics.borderAlpha).toBeGreaterThan(0);
    expect(metrics.borderWidth).toBe('1px');
    expect(metrics.boxShadow).not.toBe('none');
    expect(metrics.scrollWidth).toBeLessThanOrEqual(metrics.clientWidth + 1);
    expect(metrics.closeRights.length).toBeGreaterThan(0);
    const maxRight = Math.max(...metrics.closeRights);
    const minRight = Math.min(...metrics.closeRights);
    expect(maxRight - minRight).toBeLessThanOrEqual(2);

    // Run deterministic WCAG 2.1 AA check on the open dropdown in solid classic-dark.
    await app.evaluate(({ BrowserWindow }) => {
      const [win] = BrowserWindow.getAllWindows();
      win?.webContents.send('appearance:changed', {
        themeId: 'classic-dark',
        glass: false,
        highContrast: false,
        reducedTransparency: false,
      });
    });
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'classic-dark');
    await expect(page.locator('html')).toHaveAttribute('data-glass', 'off');
    const axe = await new AxeBuilder({ page }).withTags(wcagTags).setLegacyMode(true).analyze();
    expect(axe.violations).toEqual([]);
  } finally {
    await app.close();
  }
});
