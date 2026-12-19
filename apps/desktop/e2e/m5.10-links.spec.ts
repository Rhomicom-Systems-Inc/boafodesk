import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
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
import { reply, startHttpServer, type MockServer } from './api-mock-server';
import { openFromNewMenu } from './fixtures';

/**
 * M5.10 in the built app: Connect to fills an SSH tab that sends nothing
 * before Connect, a local forward opens in the API client and reaches a server
 * through the forward, and ssh:// links in a Markdown file, terminal output or
 * the launch arguments open no connection tab.
 */

const appDir = resolve(__dirname, '..');
const PASSWORD = 'e2e-Links-Pa55-91b2';
const mod = process.platform === 'darwin' ? 'Meta' : 'Control';

let server: TestServer;
let root: string;
let home: string;
let userData: string;

test.beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'boafodesk-m5.10-'));
  home = join(root, 'home');
  userData = join(root, 'user-data');
  for (const dir of [home, userData]) mkdirSync(dir);
  server = await startTestServer({ users: { tester: { password: PASSWORD } } });
});

test.afterEach(async () => {
  await server.close();
  rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

async function launch(extraArgs: string[] = []): Promise<{ app: ElectronApplication; page: Page }> {
  const app = await electron.launch({
    args: ['.', `--user-data-dir=${userData}`, ...extraArgs],
    cwd: appDir,
    // ~/.ssh lives in the temp home, so no real SSH config is read.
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
  await expect(page.getByRole('button', { name: /^Open file/ }).first()).toBeVisible();
  // Records what would go to the operating system instead of opening it.
  await app.evaluate(({ shell }) => {
    const opened: string[] = [];
    (globalThis as { openedExternal?: string[] }).openedExternal = opened;
    shell.openExternal = (url: string) => {
      opened.push(url);
      return Promise.resolve();
    };
  });
  return { app, page };
}

function openedExternal(app: ElectronApplication): Promise<string[]> {
  return app.evaluate(() => (globalThis as { openedExternal?: string[] }).openedExternal ?? []);
}

function sshText(page: Page): Promise<string> {
  return page
    .locator('[data-tab-kind="ssh"]:visible .xterm-rows')
    .first()
    .evaluate((el) => (el.textContent ?? '').replace(/\u00a0/g, ' '));
}

test('Connect to fills an SSH tab that sends nothing before Connect, and a forward opens in the API client', async () => {
  test.setTimeout(120_000);
  let backend: MockServer | undefined;
  const { app, page } = await launch();
  try {
    backend = await startHttpServer((_request, response) =>
      reply(response, 200, 'through the forward'),
    );
    const backendPort = Number(new URL(backend.origin).port);
    const address = `ssh://tester@127.0.0.1:${server.port}`;

    await page.getByRole('button', { name: 'Connect to...' }).click();
    const picker = page.getByRole('combobox', { name: /Type an address/ });
    await picker.fill(address);
    const option = page.getByRole('option', { name: new RegExp(`^${address}`) });
    await expect(option).toContainText('no saved session');
    await option.click();

    const tab = page.locator('[data-tab-kind="ssh"]');
    await expect(tab.getByText('Connect to this host?')).toBeVisible();
    await expect(tab.getByText(`tester@127.0.0.1:${server.port}`).first()).toBeVisible();
    // Nothing reached the server: no connection and no authentication.
    await page.waitForTimeout(500);
    expect(server.connections()).toBe(0);
    expect(server.authAttempts).toEqual([]);

    await tab.getByRole('button', { name: 'Connect', exact: true }).click();
    await page.getByRole('button', { name: 'Accept and connect' }).click();
    await tab.getByLabel('Password', { exact: true }).fill(PASSWORD);
    await tab.getByRole('button', { name: 'Continue' }).click();
    await expect.poll(() => sshText(page), { timeout: 20_000 }).toContain('welcome');

    // A local forward to the mock server, then Open in API client.
    await tab.getByRole('button', { name: 'Forwards' }).click();
    const form = tab.getByRole('group', { name: 'New port forward' });
    await form.getByLabel('Bind port', { exact: true }).fill('0');
    await form.getByLabel('Destination host', { exact: true }).fill('127.0.0.1');
    await form.getByLabel('Destination port', { exact: true }).fill(String(backendPort));
    await form.getByRole('button', { name: 'Add forward' }).click();
    const openApi = tab.getByRole('button', { name: /^Open forward .* in the API client$/ });
    await expect(openApi).toBeVisible({ timeout: 20_000 });
    await openApi.click();

    const request = page.locator('[data-tab-kind="api-request"]');
    const url = request.getByLabel('URL', { exact: true });
    await expect(url).toHaveValue(/^http:\/\/127\.0\.0\.1:\d+\/$/);
    expect(await url.inputValue()).not.toContain(String(backendPort));
    expect(backend.requests).toEqual([]);
    await request.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(request.getByText('through the forward').first()).toBeVisible({
      timeout: 20_000,
    });
    expect(backend.requests.map((item) => `${item.method} ${item.url}`)).toEqual(['GET /']);
  } finally {
    await app.close();
    await backend?.close();
  }
});

test('ssh:// links in launch arguments, a Markdown file and terminal output open no connection tab', async () => {
  test.setTimeout(120_000);
  const link = `ssh://tester@127.0.0.1:${server.port}`;
  const notes = join(root, 'links.md');
  writeFileSync(notes, `# Links\n\nConnect with [this server](${link}) or ${link} here.\n`);
  // The link goes last: on Windows, Electron refuses to start when any
  // argument follows a URL.
  const { app, page } = await launch([notes, link]);
  try {
    const markdown = page.locator('[data-tab-kind="markdown"]');
    await expect(markdown.getByRole('heading', { name: 'Links' })).toBeVisible();
    // The editor may drop an ssh: href, so find the link by its text.
    const anchor = markdown.getByText('this server', { exact: true }).first();
    await anchor.click();
    await anchor.click({ modifiers: [mod] });

    if (process.platform !== 'win32') {
      await openFromNewMenu(page, 'Terminal');
      const terminal = page.locator('[data-tab-kind="terminal"]:visible .xterm');
      await expect(terminal).toBeVisible();
      await terminal.click();
      await page.keyboard.type(`echo ${link}`);
      await page.keyboard.press('Enter');
      const rows = page.locator('[data-tab-kind="terminal"]:visible .xterm-rows');
      await expect(rows).toContainText(link, { timeout: 20_000 });
      const printed = rows.locator('div', { hasText: new RegExp(`^${link}\\s*$`) }).last();
      // The xterm screen sits over the rows, so click at the row's place.
      const box = await printed.boundingBox();
      if (!box) throw new Error('The printed link has no box');
      await page.mouse.click(box.x + 20, box.y + box.height / 2);
      await page.keyboard.down(mod);
      await page.mouse.click(box.x + 20, box.y + box.height / 2);
      await page.keyboard.up(mod);
    }

    await page.waitForTimeout(1_000);
    await expect(page.locator('[data-tab-kind="ssh"]')).toHaveCount(0);
    await expect(page.locator('[data-tab-kind="transfer"]')).toHaveCount(0);
    expect(server.connections()).toBe(0);
    expect(server.authAttempts).toEqual([]);
    expect(await openedExternal(app)).toEqual([]);
  } finally {
    await app.close();
  }
});
