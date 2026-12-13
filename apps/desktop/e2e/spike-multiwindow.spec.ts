import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  _electron as electron,
  expect,
  test,
  type ElectronApplication,
  type Page,
} from '@playwright/test';

/**
 * M0 multi-window spike: a terminal tab and an unsaved text tab move between
 * windows without losing state. Launches the built app (run `pnpm build` first).
 */

const appDir = resolve(__dirname, '..');

function windowIdOf(page: Page): Promise<number> {
  return page.evaluate(
    () => (window as unknown as { boafodesk: { windowId: number } }).boafodesk.windowId,
  );
}

function terminalText(page: Page): Promise<string> {
  return page
    .locator('[data-tab-kind="terminal"] .xterm-rows')
    .first()
    .evaluate((el) => (el.textContent ?? '').replace(/\u00a0/g, ' '));
}

async function waitForOutput(page: Page, pattern: RegExp): Promise<RegExpMatchArray> {
  let match: RegExpMatchArray | null = null;
  await expect
    .poll(
      async () => {
        match = (await terminalText(page)).match(pattern);
        return match !== null;
      },
      { timeout: 20_000 },
    )
    .toBe(true);
  if (!match) throw new Error(`No match for ${pattern}`);
  return match;
}

/** The terminal tab. Shells may set their own title, so find it by its badge. */
const terminalTab = (page: Page) =>
  page.getByRole('tab').filter({ has: page.locator('[data-badge=">_"]') });

/** The shell's process id variable: PowerShell on Windows, a POSIX shell elsewhere. */
const PID = process.platform === 'win32' ? '$PID' : '$$';

async function runInTerminal(page: Page, command: string): Promise<void> {
  // Keys typed before the shell draws its prompt can be lost (PowerShell drops them).
  await expect
    .poll(async () => (await terminalText(page)).trim(), { timeout: 20_000 })
    .not.toBe('');
  await page.locator('[data-tab-kind="terminal"] .xterm').first().click();
  await page.keyboard.type(command);
  await page.keyboard.press('Enter');
}

function processAlive(pid: string): boolean {
  try {
    return execFileSync('ps', ['-o', 'pid=', '-p', pid], { encoding: 'utf8' }).trim().length > 0;
  } catch {
    // ps exits non-zero when no process has that id.
    return false;
  }
}

async function launch() {
  const userData = mkdtempSync(join(tmpdir(), 'boafodesk-e2e-'));
  const app = await electron.launch({ args: ['.', `--user-data-dir=${userData}`], cwd: appDir });
  // The tests read terminal text from the DOM, so keep xterm on its DOM
  // renderer: with WebGL the rows are drawn on a canvas.
  const page = await app.firstWindow();
  await page.waitForLoadState('domcontentloaded');
  await page.evaluate(() =>
    (
      window as unknown as {
        boafodesk: { invoke(channel: string, request: unknown): Promise<void> };
      }
    ).boafodesk.invoke('settings:set', { key: 'terminal.gpuRendering', value: false }),
  );
  await page.reload();
  return { app, userData };
}

/**
 * Adds a text tab to `page`'s window. The text kind has no New button, so a
 * helper window sends the tab over and then closes.
 */
async function addTextTab(app: ElectronApplication, page: Page, title: string): Promise<void> {
  const targetId = await windowIdOf(page);
  const helperPromise = app.waitForEvent('window');
  await page.evaluate(() =>
    (
      window as unknown as {
        boafodesk: { invoke(channel: string, request: unknown): Promise<unknown> };
      }
    ).boafodesk.invoke('window:create', {}),
  );
  const helper = await helperPromise;
  await helper.waitForLoadState('domcontentloaded');
  await helper.evaluate(
    ({ target, tabTitle }) =>
      (
        window as unknown as {
          boafodesk: { invoke(channel: string, request: unknown): Promise<unknown> };
        }
      ).boafodesk.invoke('tab:transfer', {
        tab: {
          id: crypto.randomUUID(),
          kind: 'text',
          title: tabTitle,
          state: { bufferId: crypto.randomUUID() },
        },
        targetWindowId: target,
      }),
    { target: targetId, tabTitle: title },
  );
  await helper.close();
  await expect(page.getByRole('tab', { name: new RegExp(`^${title}`) })).toBeVisible();
}

async function moveTab(page: Page, title: string, item: string): Promise<void> {
  await page.getByTitle(`Actions for ${title}`, { exact: true }).click();
  await page.getByRole('menuitem', { name: item }).click();
}

test('terminal and unsaved text tabs move between windows without losing state', async () => {
  test.setTimeout(120_000);
  const { app, userData } = await launch();
  try {
    const first = await app.firstWindow();
    await first.waitForLoadState('domcontentloaded');
    const firstId = await windowIdOf(first);

    // Terminal: capture the shell PID and some output.
    await first.getByRole('button', { name: 'New Terminal' }).click();
    await expect(first.locator('[data-tab-kind="terminal"] .xterm')).toBeVisible();
    await runInTerminal(first, `echo pid-${PID}`);
    const [, pid] = await waitForOutput(first, /pid-(\d+)/);
    await runInTerminal(first, 'echo spike-$((6*7))');
    await waitForOutput(first, /spike-42/);

    // Text tab with unsaved text, plus a second one so the window keeps a
    // tab, and stays open, when the others move away.
    await addTextTab(app, first, 'Notes');
    await addTextTab(app, first, 'Text');
    await first.getByRole('tab', { name: /^Text/ }).click();
    const editor = first.getByRole('textbox', { name: 'Text editor' });
    await expect(editor).toBeEnabled();
    await editor.click();
    await editor.pressSequentially('unsaved spike text');
    await expect(first.getByRole('img', { name: 'Unsaved changes' })).toBeVisible();

    // Move the terminal to a new window.
    const secondPromise = app.waitForEvent('window');
    await terminalTab(first).click({ button: 'right' });
    await first.getByRole('menuitem', { name: 'Move to new window' }).click();
    const second = await secondPromise;
    await second.waitForLoadState('domcontentloaded');
    const secondId = await windowIdOf(second);
    expect(secondId).not.toBe(firstId);
    await expect(first.locator('[data-tab-kind="terminal"]')).toHaveCount(0);

    // Move the text tab to that window too.
    await moveTab(first, 'Text', `Move to window ${secondId}`);
    await expect(first.getByRole('tab', { name: /^Text/ })).toHaveCount(0);

    // The terminal kept its output and its shell.
    await waitForOutput(second, /spike-42/);
    await terminalTab(second).click();
    await runInTerminal(second, `echo again-${PID}`);
    const [, pidAfter] = await waitForOutput(second, /again-(\d+)/);
    expect(pidAfter).toBe(pid);

    // The text tab kept its unsaved text.
    await second.getByRole('tab', { name: /^Text/ }).click();
    const movedEditor = second.getByRole('textbox', { name: 'Text editor' });
    await expect(movedEditor).toHaveValue('unsaved spike text');
    await expect(second.getByRole('img', { name: 'Unsaved changes' })).toBeVisible();

    // And back to the first window, using only the keyboard.
    await second.getByRole('tab', { name: /^Text/ }).focus();
    await second.keyboard.press('Shift+F10');
    const backItem = second.getByRole('menuitem', { name: `Move to window ${firstId}` });
    await expect(second.getByRole('menuitem', { name: 'Close', exact: true })).toBeFocused();
    await expect(backItem).toBeVisible();
    // Up wraps to the last item, Merge all windows; the move item sits above it.
    await second.keyboard.press('ArrowUp');
    await second.keyboard.press('ArrowUp');
    await expect(backItem).toBeFocused();
    await second.keyboard.press('Enter');
    await expect(second.locator('[data-tab-kind="text"]')).toHaveCount(0);
    await expect(first.getByRole('textbox', { name: 'Text editor' })).toHaveValue(
      'unsaved spike text',
    );
    await expect(second.locator('[data-tab-kind="terminal"]')).toHaveCount(1);
  } finally {
    await app.close();
    rmSync(userData, { recursive: true, force: true });
  }
});

test('closing a terminal tab ends its shell, and quitting ends the rest', async () => {
  test.skip(process.platform === 'win32', 'Uses ps to check the shell process');
  test.setTimeout(60_000);
  const { app, userData } = await launch();
  try {
    const page = await app.firstWindow();
    await page.getByRole('button', { name: 'New Terminal' }).click();
    await runInTerminal(page, `echo pid-${PID}`);
    const [, closedPid] = await waitForOutput(page, /pid-(\d+)/);
    await terminalTab(page).press('Delete');
    await expect.poll(() => processAlive(closedPid!), { timeout: 5_000 }).toBe(false);

    await page.getByRole('button', { name: 'New Terminal' }).click();
    await runInTerminal(page, `echo pid-${PID}`);
    const [, openPid] = await waitForOutput(page, /pid-(\d+)/);
    await app.close();
    await expect.poll(() => processAlive(openPid!), { timeout: 5_000 }).toBe(false);
  } finally {
    await app.close();
    rmSync(userData, { recursive: true, force: true });
  }
});
