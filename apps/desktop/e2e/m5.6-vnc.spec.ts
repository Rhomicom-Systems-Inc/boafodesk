import { lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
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
import {
  startTestServer,
  type TestServer,
} from '../../../packages/ssh/src/main/test-support/ssh-server';
import { startRfbStub, type RfbStub } from '../../../packages/vnc/src/test-support/rfb-stub';
import { appDir, noOsKeyStore, noOsKeyStoreReason } from './fixtures';

/**
 * M5.6 in the built app, against the in-process RFB stub server: a direct
 * connection warns first, a wrong password is refused once, view-only keeps
 * keys from the server until control is turned on, a tab moved to a new
 * window signs in again without asking, a saved password is on disk in no
 * plain form, and the SSH route reaches the server through the in-process SSH
 * test server and keeps that connection when the tab moves.
 */

const VNC_PASSWORD = 'e2e-Vnc-4d9b2e';
const SSH_PASSWORD = 'e2e-Ssh-81c7aa';
const mod = process.platform === 'darwin' ? 'Meta' : 'Control';

interface MessageBox {
  message: string;
  detail?: string;
  buttons: string[];
}

let root: string;
let userData: string;
let home: string;
let stub: RfbStub;
let sshServer: TestServer | null = null;

test.beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'boafodesk-m5.6-'));
  userData = join(root, 'user-data');
  home = join(root, 'home');
  for (const dir of [userData, home]) mkdirSync(dir);
});

test.afterEach(async () => {
  await stub?.close();
  await sshServer?.close();
  sshServer = null;
  rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

async function launch(): Promise<{ app: ElectronApplication; page: Page }> {
  const app = await electron.launch({
    args: ['.', `--user-data-dir=${userData}`],
    cwd: appDir,
    // known_hosts and ~/.ssh live in the temp home.
    env: { ...process.env, HOME: home, USERPROFILE: home },
  });
  const page = await app.firstWindow();
  await page.waitForLoadState('domcontentloaded');
  await stubMessageBox(app);
  return { app, page };
}

/** Records dialog.showMessageBox calls in main and answers with the first button. */
async function stubMessageBox(app: ElectronApplication): Promise<void> {
  await app.evaluate(({ dialog }) => {
    const seen: unknown[] = [];
    (globalThis as unknown as { messageBoxes: unknown[] }).messageBoxes = seen;
    dialog.showMessageBox = (async (...args: unknown[]) => {
      seen.push(args.length > 1 ? args[1] : args[0]);
      return { response: 0, checkboxChecked: false };
    }) as typeof dialog.showMessageBox;
  });
}

function messageBoxes(app: ElectronApplication): Promise<MessageBox[]> {
  return app.evaluate(() => (globalThis as unknown as { messageBoxes: MessageBox[] }).messageBoxes);
}

async function openVncTab(page: Page): Promise<Locator> {
  // Right after start the shortcut can arrive before the workbench listens for it.
  const field = page.locator('.kd-quickpick-input');
  await expect(async () => {
    if (!(await field.isVisible())) await page.keyboard.press(`${mod}+Shift+p`);
    await expect(field).toBeFocused({ timeout: 1_000 });
  }).toPass({ timeout: 15_000 });
  await page.keyboard.type('VNC: New connection');
  await page.getByRole('option', { name: /^VNC: New connection/ }).click();
  const tab = page.locator('[data-tab-kind="vnc"]:visible');
  await expect(tab.getByLabel('Host', { exact: true })).toBeVisible();
  return tab;
}

async function fillTarget(tab: Locator, port: number, route: string): Promise<void> {
  await tab.getByLabel('Host', { exact: true }).fill('127.0.0.1');
  await tab.getByLabel('Port', { exact: true }).fill(String(port));
  await tab.getByLabel('Route', { exact: true }).selectOption({ label: route });
}

/** Focuses noVNC's canvas, where it listens for keys, and types. */
async function typeOnScreen(tab: Locator, text: string): Promise<void> {
  const canvas = tab.locator('.kd-vnc-screen canvas');
  await canvas.focus();
  await canvas.page().keyboard.type(text);
}

const keyEvents = (): number => stub.messages.filter((m) => m.kind === 'KeyEvent').length;

/** Every regular file under `dir`, recursively. Links (such as Chromium's Singleton ones) are skipped. */
function filesUnder(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    const stats = lstatSync(path);
    if (stats.isDirectory()) return filesUnder(path);
    return stats.isFile() ? [path] : [];
  });
}

function windowIdOf(page: Page): Promise<number> {
  return page.evaluate(
    () => (window as unknown as { boafodesk: { windowId: number } }).boafodesk.windowId,
  );
}

test('direct: warns, refuses a wrong password once, enforces view-only, moves windows and keeps no plain-text password', async () => {
  test.skip(noOsKeyStore, noOsKeyStoreReason);
  test.setTimeout(120_000);
  stub = await startRfbStub({ password: VNC_PASSWORD, width: 64, height: 48, name: 'E2E screen' });
  const { app, page } = await launch();
  try {
    let tab = await openVncTab(page);

    // Quick connect with a wrong password: the warning comes first, then one refused attempt.
    await fillTarget(tab, stub.port, 'Direct (not encrypted)');
    await tab.getByRole('button', { name: 'Connect', exact: true }).click();
    await expect.poll(async () => (await messageBoxes(app)).length).toBe(1);
    expect((await messageBoxes(app))[0]?.message).toBe('This connection is not encrypted');
    await tab.getByLabel('Password', { exact: true }).fill('not-the-password');
    await tab.getByRole('button', { name: 'Sign in' }).click();
    await expect(tab.getByText('The server refused the password.')).toBeVisible();
    await page.waitForTimeout(1_000);
    expect(stub.authAttempts).toEqual([false]);
    await expect(tab.getByRole('button', { name: 'Sign in' })).toHaveCount(0);

    // Save a connection with the right password and connect with it: no question asked.
    await tab.getByRole('button', { name: 'Other connection' }).click();
    await tab.getByLabel('Name', { exact: true }).fill('E2E desktop');
    await fillTarget(tab, stub.port, 'Direct (not encrypted)');
    await tab.getByLabel('Password', { exact: true }).fill(VNC_PASSWORD);
    await tab.getByRole('button', { name: 'Save connection' }).click();
    await tab.getByRole('button', { name: 'Connect to E2E desktop' }).click();
    await expect.poll(async () => (await messageBoxes(app)).length).toBe(2);
    await expect(tab.getByText('Connected to E2E screen')).toBeVisible({ timeout: 20_000 });
    expect(stub.authAttempts).toEqual([false, true]);
    await expect(tab.getByRole('button', { name: 'Sign in' })).toHaveCount(0);
    await expect(tab.locator('.kd-vnc-screen canvas')).toBeVisible();
    await stub.waitFor(() => stub.messages.some((m) => m.kind === 'FramebufferUpdateRequest'));

    // View-only: typed keys never reach the server.
    const control = tab.getByRole('button', { name: 'Control the remote desktop' });
    await expect(control).toHaveAttribute('aria-pressed', 'false');
    await typeOnScreen(tab, 'blocked');
    await page.waitForTimeout(1_000);
    expect(keyEvents()).toBe(0);

    // Control on: they do.
    await control.click();
    await expect(control).toHaveAttribute('aria-pressed', 'true');
    await typeOnScreen(tab, 'ok');
    await stub.waitFor(() => keyEvents() > 0, 10_000);

    // Moving the tab to a new window signs in a new stream with the kept password.
    const firstId = await windowIdOf(page);
    const connections = stub.connectionCount;
    const secondPromise = app.waitForEvent('window');
    await page.getByTitle('Actions for E2E desktop', { exact: true }).click();
    await page.getByRole('menuitem', { name: 'Move to new window' }).click();
    const second = await secondPromise;
    await second.waitForLoadState('domcontentloaded');
    expect(await windowIdOf(second)).not.toBe(firstId);
    await expect(page.locator('[data-tab-kind="vnc"]')).toHaveCount(0);
    tab = second.locator('[data-tab-kind="vnc"]:visible');
    // The moved tab does not learn the desktop name again, so it shows the plain status.
    await expect(tab.getByText(/^Connected/)).toBeVisible({ timeout: 20_000 });
    await expect(tab.locator('.kd-vnc-screen canvas')).toBeVisible();
    expect(stub.connectionCount).toBe(connections + 1);
    expect(stub.authAttempts).toEqual([false, true, true]);
    await expect(tab.getByRole('button', { name: 'Sign in' })).toHaveCount(0);
    expect(await messageBoxes(app)).toHaveLength(2);
    // The old stream is closed, so only the new one is open, and it still takes keys.
    await stub.waitFor(() => stub.clientCount === 1 && stub.signedInCount === 1, 10_000);
    const keysBefore = keyEvents();
    await typeOnScreen(tab, 'moved');
    await stub.waitFor(() => keyEvents() > keysBefore, 10_000);
  } finally {
    await app.close();
  }

  // The saved password is in no file under userData, in any common form. This
  // runs after the app quits, because Windows locks the files Chromium has open.
  const encodings = [
    Buffer.from(VNC_PASSWORD),
    Buffer.from(Buffer.from(VNC_PASSWORD).toString('base64')),
    Buffer.from(VNC_PASSWORD, 'utf16le'),
  ];
  for (const path of filesUnder(userData)) {
    const bytes = readFileSync(path);
    for (const needle of encodings) {
      expect(bytes.includes(needle), `${path} holds the password`).toBe(false);
    }
  }
});

test('ssh: connects through a tunnel without a warning and keeps the SSH connection on a window move', async () => {
  test.setTimeout(120_000);
  stub = await startRfbStub({ width: 64, height: 48, name: 'Tunnelled screen' });
  sshServer = await startTestServer({ users: { tester: { password: SSH_PASSWORD } } });
  const { app, page } = await launch();
  try {
    // A saved SSH session to route through.
    await page.getByRole('button', { name: 'New SSH session' }).click();
    const editor = page.locator('[data-tab-kind="ssh-profile"]');
    await editor.getByLabel('Name', { exact: true }).fill('Jump host');
    await editor.getByLabel('Host', { exact: true }).fill('127.0.0.1');
    await editor.getByLabel('Port', { exact: true }).fill(String(sshServer.port));
    await editor.getByLabel('User name', { exact: true }).fill('tester');
    await editor.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(editor.getByText('Saved.', { exact: true })).toBeVisible();

    const tab = await openVncTab(page);
    await fillTarget(tab, stub.port, 'Through SSH: Jump host');
    await tab.getByRole('button', { name: 'Connect', exact: true }).click();

    // The SSH prompts show in the VNC tab. Nothing reaches the VNC server before they are answered.
    await tab.getByRole('button', { name: 'Accept and connect' }).click();
    await tab.getByLabel('Password', { exact: true }).fill(SSH_PASSWORD);
    await tab.getByRole('button', { name: 'Continue' }).click();
    await expect(tab.getByText('Connected to Tunnelled screen')).toBeVisible({ timeout: 20_000 });
    expect(await messageBoxes(app)).toEqual([]);
    expect(stub.clientCount).toBe(1);
    await expect(tab.locator('.kd-vnc-screen canvas')).toBeVisible();
    await stub.waitFor(() => stub.messages.some((m) => m.kind === 'FramebufferUpdateRequest'));
    // The SSH connection carries no shell.
    expect(sshServer.shellChannels()).toBe(0);

    // Moving the tab keeps the SSH connection: no new SSH sign-in, a new VNC stream.
    const sshSignIns = sshServer.authAttempts.length;
    const connections = stub.connectionCount;
    const secondPromise = app.waitForEvent('window');
    await page.getByTitle(`Actions for 127.0.0.1:${stub.port}`, { exact: true }).click();
    await page.getByRole('menuitem', { name: 'Move to new window' }).click();
    const second = await secondPromise;
    await second.waitForLoadState('domcontentloaded');
    const moved = second.locator('[data-tab-kind="vnc"]:visible');
    await expect(moved.getByText(/^Connected/)).toBeVisible({ timeout: 20_000 });
    await expect(moved.locator('.kd-vnc-screen canvas')).toBeVisible();
    await stub.waitFor(() => stub.clientCount === 1 && stub.connectionCount === connections + 1);
    expect(sshServer.authAttempts).toHaveLength(sshSignIns);
    await expect(moved.getByRole('button', { name: 'Continue' })).toHaveCount(0);

    // The stream runs through the SSH connection: when that server goes away, so does the session.
    await sshServer.close();
    sshServer = null;
    await expect(moved.getByRole('button', { name: 'Reconnect' })).toBeVisible({ timeout: 20_000 });
    await stub.waitFor(() => stub.clientCount === 0, 10_000);
  } finally {
    await app.close();
  }
});

test('shows the OS cursor in view-only mode and the 11x11 fallback dot or server cursor in control mode', async () => {
  test.setTimeout(120_000);
  stub = await startRfbStub({ width: 64, height: 48, name: 'Cursor screen' });
  const { app, page } = await launch();
  try {
    const tab = await openVncTab(page);
    await fillTarget(tab, stub.port, 'Direct (not encrypted)');
    await tab.getByRole('button', { name: 'Connect', exact: true }).click();
    await expect.poll(async () => (await messageBoxes(app)).length).toBe(1);
    await expect(tab.getByText('Connected to Cursor screen')).toBeVisible({ timeout: 20_000 });
    await stub.waitFor(() => stub.messages.some((m) => m.kind === 'FramebufferUpdateRequest'));

    const screen = tab.locator('.kd-vnc-screen');
    const canvas = tab.locator('.kd-vnc-screen canvas');
    await expect(canvas).toBeVisible();
    await expect(screen).toHaveClass(/\bkd-vnc-view-only\b/);
    await expect.poll(() => screen.evaluate((el) => getComputedStyle(el).cursor)).toBe('default');
    await expect
      .poll(() => canvas.evaluate((el) => getComputedStyle(el).pointerEvents))
      .toBe('none');

    const control = tab.getByRole('button', { name: 'Control the remote desktop' });
    await control.click();
    await expect(control).toHaveAttribute('aria-pressed', 'true');
    await expect(screen).not.toHaveClass(/\bkd-vnc-view-only\b/);
    await expect
      .poll(() => canvas.evaluate((el) => getComputedStyle(el).pointerEvents))
      .toBe('auto');

    const readCursorState = () =>
      page.evaluate(() => {
        const inner = document.querySelector<HTMLCanvasElement>('.kd-vnc-screen canvas');
        const fallback = document.querySelector<HTMLCanvasElement>('body > canvas');
        return {
          cssCursor: inner?.style.cursor ?? '',
          fallbackWidth: fallback?.width ?? 0,
          fallbackHeight: fallback?.height ?? 0,
          fallbackVisible: fallback ? getComputedStyle(fallback).visibility === 'visible' : false,
        };
      });

    let dotState = await readCursorState();
    await expect
      .poll(async () => {
        dotState = await readCursorState();
        return (
          dotState.cssCursor.includes('url("data:image/png;base64,') ||
          (dotState.fallbackWidth === 11 && dotState.fallbackHeight === 11)
        );
      })
      .toBe(true);

    // Push a 4x4 opaque server cursor (-239) and verify the cursor updates from the 11x11 dot.
    stub.sendCursorUpdate(4, 4, 1, 1);
    await expect
      .poll(async () => {
        const next = await readCursorState();
        return (
          (next.cssCursor.includes('url("data:image/png;base64,') &&
            next.cssCursor !== dotState.cssCursor) ||
          (next.fallbackWidth === 4 && next.fallbackHeight === 4)
        );
      })
      .toBe(true);

    // Returning to view-only restores the local default cursor and hides any fallback canvas.
    await control.click();
    await expect(control).toHaveAttribute('aria-pressed', 'false');
    await expect(screen).toHaveClass(/\bkd-vnc-view-only\b/);
    await expect.poll(() => screen.evaluate((el) => getComputedStyle(el).cursor)).toBe('default');
    await expect
      .poll(() => canvas.evaluate((el) => getComputedStyle(el).pointerEvents))
      .toBe('none');
    await expect.poll(async () => (await readCursorState()).fallbackVisible).toBe(false);

    await tab.getByRole('button', { name: 'Disconnect' }).click();
    await expect
      .poll(() => page.evaluate(() => document.querySelectorAll('body > canvas').length))
      .toBe(0);
  } finally {
    await app.close();
  }
});
