import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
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
 * M2 in the built app: quick connect to an in-process SSH server, accept its
 * host key, answer and save a password, type in the remote shell, upload a
 * file from the SFTP sidebar, and find the password in no file on disk.
 */

const appDir = resolve(__dirname, '..');
const PASSWORD = 'e2e-Pa55word-7f3c1a';

let server: TestServer;
let root: string;
let home: string;
let userData: string;
let sftpRoot: string;

test.beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'boafodesk-m2-'));
  home = join(root, 'home');
  userData = join(root, 'user-data');
  sftpRoot = join(root, 'sftp');
  for (const dir of [home, userData, sftpRoot]) mkdirSync(dir);
  server = await startTestServer({ users: { tester: { password: PASSWORD } }, sftpRoot });
});

test.afterEach(async () => {
  await server.close();
  rmSync(root, { recursive: true, force: true });
});

async function launch(): Promise<{ app: ElectronApplication; page: Page }> {
  const app = await electron.launch({
    args: ['.', `--user-data-dir=${userData}`],
    cwd: appDir,
    // ~/.ssh lives in the temp home, so the test can check it stays untouched.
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

function sshText(page: Page): Promise<string> {
  return page
    .locator('[data-tab-kind="ssh"]:visible .xterm-rows')
    .first()
    .evaluate((el) => (el.textContent ?? '').replace(/\u00a0/g, ' '));
}

/** Saves a session through the editor tab. A saved session may keep its password. */
async function createSession(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'New SSH session' }).click();
  const editor = page.locator('[data-tab-kind="ssh-profile"]');
  await editor.getByLabel('Name', { exact: true }).fill('E2E server');
  await editor.getByLabel('Host', { exact: true }).fill('127.0.0.1');
  await editor.getByLabel('Port', { exact: true }).fill(String(server.port));
  await editor.getByLabel('User name', { exact: true }).fill('tester');
  await editor.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(editor.getByText('Saved.', { exact: true })).toBeVisible();
}

async function connectSession(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'SSH sessions' }).click();
  await page.getByRole('treeitem', { name: /E2E server/ }).dblclick();
}

/** Every file under `dir`, recursively. */
function filesUnder(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? filesUnder(path) : [path];
  });
}

test('connects, saves a password, uploads through the sidebar and stores no secret in plain text', async () => {
  test.skip(noOsKeyStore, noOsKeyStoreReason);
  test.setTimeout(120_000);
  const { app, page } = await launch();
  try {
    await createSession(page);
    await connectSession(page);

    // Unknown host key: nothing is sent before the user accepts.
    await expect(page.getByText(`Unknown host`)).toBeVisible();
    expect(server.authAttempts).toEqual([]);
    await page.getByRole('button', { name: 'Accept and connect' }).click();

    const tab = page.locator('[data-tab-kind="ssh"]');
    await tab.getByLabel('Password', { exact: true }).fill(PASSWORD);
    await tab.getByLabel('Save', { exact: true }).check();
    await tab.getByRole('button', { name: 'Continue' }).click();

    await expect.poll(() => sshText(page), { timeout: 20_000 }).toContain('welcome');
    await page.locator('[data-tab-kind="ssh"] .xterm').first().click();
    await page.keyboard.type('ping');
    await expect.poll(() => sshText(page), { timeout: 10_000 }).toContain('out:p');

    // The accepted key went to Boafodesk's own file only.
    // Host names are hashed, so look for the key itself.
    expect(readFileSync(join(userData, 'known_hosts'), 'utf8')).toContain(
      server.hostKey.blob.toString('base64'),
    );
    expect(existsSync(join(home, '.ssh', 'known_hosts'))).toBe(false);

    // Upload a file from the SFTP sidebar.
    const local = join(root, 'upload-me.txt');
    writeFileSync(local, 'uploaded through the sidebar\n');
    await app.evaluate(({ dialog }, picked) => {
      dialog.showOpenDialog = (() =>
        Promise.resolve({ canceled: false, filePaths: [picked] })) as typeof dialog.showOpenDialog;
    }, local);
    await page.getByRole('button', { name: 'SFTP files' }).click();
    const sidebar = page.getByRole('complementary', { name: 'SFTP files' });
    await expect(sidebar.getByRole('listbox', { name: 'Remote files' })).toBeVisible();
    await sidebar.getByRole('button', { name: 'Upload' }).click();
    await expect
      .poll(() => filesUnder(sftpRoot).map((path) => readFileSync(path, 'utf8')), {
        timeout: 20_000,
      })
      .toContain('uploaded through the sidebar\n');
    await expect(sidebar.getByRole('option', { name: /^upload-me\.txt,/ })).toBeVisible();
  } finally {
    await app.close();
  }

  // A second run connects with the saved password and asks nothing.
  const second = await launch();
  try {
    // The restored tab waits for the user, also after launch() reloads the page.
    // The speed dashboard opens in front at startup, so bring the SSH tab forward first.
    await second.page.getByRole('tab', { name: 'tester@127.0.0.1' }).click();
    const restored = second.page.locator('[data-tab-kind="ssh"]').first();
    await expect(restored.getByText(/This session is no longer running/)).toBeVisible();
    await connectSession(second.page);
    await expect.poll(() => sshText(second.page), { timeout: 20_000 }).toContain('welcome');
    await expect(second.page.getByRole('button', { name: 'Continue' })).toHaveCount(0);
  } finally {
    await second.app.close();
  }

  const encodings = [
    Buffer.from(PASSWORD),
    Buffer.from(Buffer.from(PASSWORD).toString('base64')),
    Buffer.from(PASSWORD, 'utf16le'),
  ];
  for (const path of filesUnder(userData)) {
    const bytes = readFileSync(path);
    for (const needle of encodings) {
      expect(bytes.includes(needle), `${path} holds the password`).toBe(false);
    }
  }
});
