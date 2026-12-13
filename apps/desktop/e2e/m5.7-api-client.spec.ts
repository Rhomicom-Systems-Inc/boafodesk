import { randomUUID } from 'node:crypto';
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
  type Locator,
  type Page,
} from '@playwright/test';
import {
  reply,
  selfSignedCertificate,
  startHttpServer,
  startHttpsServer,
  type MockServer,
} from './api-mock-server';
import { appDir, noOsKeyStore, noOsKeyStoreReason } from './fixtures';

/**
 * M5.7 API client in the built app, against local HTTP and HTTPS servers
 * started in the test process: specs render, local and remote $refs are
 * refused without consent, redirects drop credentials and secret headers,
 * a 307 with a body waits for confirmation, a self-signed certificate fails
 * until trusted, a secret never reaches a file or log in plain text, a large
 * response streams to a spool file without freezing the window, Cancel
 * closes the socket, and a YAML alias bomb fails cleanly. Native dialogs are
 * stubbed in main: message boxes answer "yes" (button 0) and the open dialog
 * returns the path the test set.
 */

interface BoafodeskWindow {
  boafodesk: { invoke(channel: string, request?: unknown): Promise<unknown> };
}

interface MessageBox {
  message: string;
  detail?: string;
  buttons: string[];
}

interface E2eGlobals {
  e2eMessageBoxes: MessageBox[];
  e2eMessageBoxAnswer: number;
  e2eOpenPath: string | null;
}

const mod = process.platform === 'darwin' ? 'Meta' : 'Control';
const FIXTURES = resolve(__dirname, '../../../packages/apiclient/src/spec/fixtures');
const MIB = 1024 * 1024;

let root: string;
let userData: string;
let servers: MockServer[] = [];
let logs: string[] = [];

test.beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'boafodesk-m5.7-'));
  userData = join(root, 'user-data');
  mkdirSync(userData);
  servers = [];
  logs = [];
});

test.afterEach(async () => {
  await Promise.all(servers.map((server) => server.close()));
  rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

async function serve(server: Promise<MockServer>): Promise<MockServer> {
  const started = await server;
  servers.push(started);
  return started;
}

async function launch(): Promise<{ app: ElectronApplication; page: Page }> {
  const app = await electron.launch({
    args: ['.', `--user-data-dir=${userData}`],
    cwd: appDir,
    env: { ...process.env, BOAFODESK_NO_GLASS: '1' },
  });
  app.process().stdout?.on('data', (chunk: Buffer) => logs.push(chunk.toString('utf8')));
  app.process().stderr?.on('data', (chunk: Buffer) => logs.push(chunk.toString('utf8')));
  const page = await app.firstWindow();
  await page.waitForLoadState('domcontentloaded');
  await stubDialogs(app);
  return { app, page };
}

/** Records message boxes and answers them, and answers open dialogs with e2eOpenPath. */
async function stubDialogs(app: ElectronApplication): Promise<void> {
  await app.evaluate(({ dialog }) => {
    const state = globalThis as unknown as E2eGlobals;
    state.e2eMessageBoxes = [];
    state.e2eMessageBoxAnswer = 0;
    state.e2eOpenPath = null;
    dialog.showMessageBox = (async (...args: unknown[]) => {
      state.e2eMessageBoxes.push((args.length > 1 ? args[1] : args[0]) as MessageBox);
      return { response: state.e2eMessageBoxAnswer, checkboxChecked: false };
    }) as typeof dialog.showMessageBox;
    dialog.showOpenDialog = (async () =>
      state.e2eOpenPath === null
        ? { canceled: true, filePaths: [] }
        : { canceled: false, filePaths: [state.e2eOpenPath] }) as typeof dialog.showOpenDialog;
  });
}

async function setOpenPath(app: ElectronApplication, path: string): Promise<void> {
  await app.evaluate((_electron, chosen) => {
    (globalThis as unknown as E2eGlobals).e2eOpenPath = chosen;
  }, path);
}

function messageBoxes(app: ElectronApplication): Promise<MessageBox[]> {
  return app.evaluate(() => (globalThis as unknown as E2eGlobals).e2eMessageBoxes);
}

function invoke(page: Page, channel: string, request?: unknown): Promise<unknown> {
  return page.evaluate(
    ({ channel: name, request: body }) =>
      (window as unknown as BoafodeskWindow).boafodesk.invoke(name, body),
    { channel, request },
  );
}

async function runCommand(page: Page, title: string): Promise<void> {
  // Right after start the shortcut can arrive before the workbench listens for it.
  const field = page.locator('.kd-quickpick-input');
  await expect(async () => {
    if (!(await field.isVisible())) await page.keyboard.press(`${mod}+Shift+p`);
    await expect(field).toBeFocused({ timeout: 1_000 });
  }).toPass({ timeout: 15_000 });
  await page.keyboard.type(title);
  await page.getByRole('option', { name: new RegExp(`^${title}`) }).click();
}

async function openRequestTab(page: Page): Promise<Locator> {
  await runCommand(page, 'API: New request');
  const tab = page.locator('[data-tab-kind="api-request"]');
  await expect(tab.getByLabel('URL', { exact: true })).toBeVisible();
  return tab;
}

async function openSpecFile(app: ElectronApplication, page: Page, path: string): Promise<Locator> {
  await setOpenPath(app, path);
  await runCommand(page, 'API: Open API spec from file');
  return page.locator('[data-tab-kind="api-spec"]');
}

/** Saves a bearer token through the write-only secret field. */
async function saveBearerSecret(tab: Locator, value: string): Promise<void> {
  await tab.getByLabel('Sign-in type').selectOption('bearer');
  await tab.getByLabel('Token', { exact: true }).fill(value);
  await tab.getByRole('button', { name: 'Save to vault' }).click();
  await expect(tab.locator('.kd-badge:visible', { hasText: 'Saved in vault' })).toHaveCount(1);
}

async function addHeader(tab: Locator, index: number, name: string, value: string): Promise<void> {
  const group = tab.getByRole('group', { name: 'Headers', exact: true });
  await group.getByRole('button', { name: 'Add row' }).click();
  await group.getByLabel(`Headers row ${index} name`).fill(name);
  await group.getByLabel(`Headers row ${index} value`).fill(value);
}

/** Every file under `dir`, recursively. */
function filesUnder(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? filesUnder(path) : [path];
  });
}

/** Round trip of a trivial evaluate, or Infinity when it does not answer within `limitMs`. */
async function probe(page: Page, limitMs: number): Promise<number> {
  const started = Date.now();
  const answered = await Promise.race([
    page.evaluate(() => 1 + 1).then(() => true),
    new Promise<false>((done) => setTimeout(() => done(false), limitMs)),
  ]);
  return answered ? Date.now() - started : Number.POSITIVE_INFINITY;
}

test('renders operations of the Swagger 2.0, OpenAPI 3.0 and OpenAPI 3.1 fixtures', async () => {
  const { app, page } = await launch();
  try {
    const tab = await openSpecFile(app, page, join(FIXTURES, 'swagger-2.0.json'));
    await expect(tab.getByText('Version 1.0.0, Swagger 2.0')).toBeVisible();
    await expect(tab.locator('details[data-key="get /pets/{petId}"]')).toBeVisible();
    await expect(tab.locator('details[data-key="put /pets/{petId}"]')).toBeVisible();

    await setOpenPath(app, join(FIXTURES, 'openapi-3.0.yaml'));
    await tab.getByRole('button', { name: 'Open file...' }).click();
    await expect(tab.getByText('Version 2.1, OpenAPI 3.0')).toBeVisible();
    for (const key of ['get /orders', 'post /orders', 'get /ping']) {
      await expect(tab.locator(`details[data-key="${key}"]`)).toBeVisible();
    }
    // The description's markup stays text.
    await expect(tab.getByText('<script>alert(1)</script> stays plain text.')).toBeVisible();
    expect(await tab.locator('script').count()).toBe(0);

    await setOpenPath(app, join(FIXTURES, 'openapi-3.1.json'));
    await tab.getByRole('button', { name: 'Open file...' }).click();
    await expect(tab.getByText('Version 3, OpenAPI 3.1')).toBeVisible();
    const operation = tab.locator('details[data-key="get /events/{id}"]');
    await expect(operation).toBeVisible();
    await operation.locator('summary').click();
    await expect(operation.getByRole('button', { name: 'Try it' })).toBeVisible();
  } finally {
    await app.close();
  }
});

test('refuses local $refs with a warning and fetches remote ones only after consent', async () => {
  const remote = await serve(
    startHttpServer((_request, response) =>
      reply(response, 200, 'Pet:\n  type: object\n  title: RemotePet\n', {
        'Content-Type': 'application/yaml',
      }),
    ),
  );
  const { app, page } = await launch();
  try {
    const tab = await openSpecFile(app, page, join(FIXTURES, 'local-refs.yaml'));
    await expect(tab.getByText('Version 1, OpenAPI 3.0')).toBeVisible();
    const warnings = tab.locator('details', { has: page.getByText(/^Warnings \(\d+\)$/) });
    await warnings.locator('summary').click();
    await expect(warnings).toContainText('Not followed: $ref to a local file, file:///etc/passwd');
    await expect(warnings).toContainText('Not followed: $ref to a local file, ./x.yaml');
    await tab.locator('details[data-key="get /secret"] summary').click();
    // Nothing of /etc/passwd made it into the view.
    await expect(tab.locator('details[data-key="get /secret"]')).toContainText('passwd');
    await expect(tab).not.toContainText('root:');

    const specPath = join(root, 'remote-refs.yaml');
    writeFileSync(
      specPath,
      [
        'openapi: 3.0.0',
        "info: { title: Remote, version: '1' }",
        'paths:',
        '  /pets:',
        '    get:',
        '      responses:',
        "        '200':",
        '          description: Pets',
        '          content:',
        '            application/json:',
        `              schema: { $ref: '${remote.origin}/common.yaml#/Pet' }`,
        '',
      ].join('\n'),
    );
    await setOpenPath(app, specPath);
    await tab.getByRole('button', { name: 'Open file...' }).click();
    await expect(
      tab.getByRole('heading', { name: 'This spec refers to other sites' }),
    ).toBeVisible();
    await expect(tab.getByRole('listitem').filter({ hasText: remote.origin })).toBeVisible();
    expect(remote.requests).toHaveLength(0);

    await tab.getByRole('button', { name: 'Do not allow' }).click();
    await expect(
      tab.getByText('The spec was not loaded because the sites were not allowed.'),
    ).toBeVisible();
    expect(remote.requests).toHaveLength(0);

    await tab.getByRole('button', { name: 'Reload' }).click();
    await tab.getByRole('button', { name: 'Allow and load' }).click();
    await expect(tab.getByRole('heading', { name: 'Remote', exact: true })).toBeVisible();
    expect(remote.requests.map((request) => request.url)).toEqual(['/common.yaml']);
    expect(remote.requests[0]?.headers['authorization']).toBeUndefined();
    expect(remote.requests[0]?.headers['cookie']).toBeUndefined();
  } finally {
    await app.close();
  }
});

test('refuses a remote $ref that redirects to an origin that is not allowed', async () => {
  const other = await serve(
    startHttpServer((_request, response) => reply(response, 200, 'Pet: { type: object }\n')),
  );
  const first = await serve(
    startHttpServer((_request, response) =>
      reply(response, 302, '', { Location: `${other.origin}/pet.yaml` }),
    ),
  );
  const specPath = join(root, 'redirected-ref.yaml');
  writeFileSync(
    specPath,
    [
      'openapi: 3.0.0',
      "info: { title: Redirected, version: '1' }",
      'paths:',
      '  /pets:',
      '    get:',
      '      responses:',
      "        '200':",
      '          description: Pets',
      '          content:',
      '            application/json:',
      `              schema: { $ref: '${first.origin}/moved.yaml#/Pet' }`,
      '',
    ].join('\n'),
  );
  const { app, page } = await launch();
  try {
    const tab = await openSpecFile(app, page, specPath);
    const consent = tab.getByRole('heading', { name: 'This spec refers to other sites' });
    await expect(consent).toBeVisible();
    await expect(tab.getByRole('listitem').filter({ hasText: first.origin })).toBeVisible();
    await tab.getByRole('button', { name: 'Allow and load' }).click();

    // The redirect hop to the second origin stops the fetch and asks again.
    await expect(tab.getByRole('listitem').filter({ hasText: other.origin })).toBeVisible();
    await expect(tab.getByRole('listitem').filter({ hasText: first.origin })).toHaveCount(0);
    expect(first.requests.map((request) => request.url)).toEqual(['/moved.yaml']);
    expect(other.requests).toHaveLength(0);

    await tab.getByRole('button', { name: 'Do not allow' }).click();
    await expect(
      tab.getByText('The spec was not loaded because the sites were not allowed.'),
    ).toBeVisible();
    expect(other.requests).toHaveLength(0);
  } finally {
    await app.close();
  }
});

test('a cross-origin redirect drops Authorization and a secret-backed header', async () => {
  test.skip(noOsKeyStore, noOsKeyStoreReason);
  const secret = `e2e-token-${randomUUID()}`;
  const second = await serve(startHttpServer((_request, response) => reply(response, 200, 'ok')));
  const first = await serve(
    startHttpServer((_request, response) =>
      reply(response, 302, '', { Location: `${second.origin}/landing` }),
    ),
  );
  const { app, page } = await launch();
  try {
    const tab = await openRequestTab(page);
    await saveBearerSecret(tab, secret);
    await addHeader(tab, 1, 'X-Secret', '{{secret:auth-token}}');
    await addHeader(tab, 2, 'X-Plain', 'visible');
    await tab.getByLabel('URL', { exact: true }).fill(`${first.origin}/start`);
    await tab.getByRole('button', { name: 'Send', exact: true }).click();

    await expect(tab.locator('.kd-api-response-head')).toContainText('200');
    await expect(tab.getByText(`Final URL: ${second.origin}/landing`)).toBeVisible();

    expect(first.requests).toHaveLength(1);
    expect(first.requests[0]?.headers['authorization']).toBe(`Bearer ${secret}`);
    expect(first.requests[0]?.headers['x-secret']).toBe(secret);
    expect(second.requests).toHaveLength(1);
    const landed = second.requests[0]?.headers ?? {};
    expect(landed['authorization']).toBeUndefined();
    expect(landed['x-secret']).toBeUndefined();
    expect(landed['x-plain']).toBe('visible');

    // One question, for the first origin only.
    const boxes = await messageBoxes(app);
    expect(boxes).toHaveLength(1);
    expect(boxes[0]?.message).toContain('auth-token');
    expect(boxes[0]?.detail).toContain(first.origin);
  } finally {
    await app.close();
  }
});

test('a cross-origin 307 with a body waits for confirmation before anything is sent there', async () => {
  const second = await serve(
    startHttpServer((_request, response) => reply(response, 200, 'received')),
  );
  const first = await serve(
    startHttpServer((_request, response) =>
      reply(response, 307, '', { Location: `${second.origin}/target` }),
    ),
  );
  const { app, page } = await launch();
  try {
    const tab = await openRequestTab(page);
    await tab.getByLabel('Method').selectOption('POST');
    await tab.getByLabel('URL', { exact: true }).fill(`${first.origin}/submit`);
    await tab.getByLabel('Body type').selectOption('raw');
    await tab.getByLabel('Content type').fill('text/plain');
    await tab.getByLabel('Body text').fill('hello-body');
    await tab.getByRole('button', { name: 'Send', exact: true }).click();

    await expect(
      tab.getByText(
        `The server answered 307 and asks to send the same request, with its body, to ${second.origin} instead of ${first.origin}.`,
      ),
    ).toBeVisible();
    expect(first.requests).toHaveLength(1);
    expect(first.requests[0]?.body).toBe('hello-body');
    expect(second.requests).toHaveLength(0);

    await tab.getByRole('button', { name: `Resend to ${second.origin}` }).click();
    await expect(tab.locator('.kd-api-response-head')).toContainText('200');
    expect(second.requests).toHaveLength(1);
    expect(second.requests[0]?.method).toBe('POST');
    expect(second.requests[0]?.body).toBe('hello-body');
  } finally {
    await app.close();
  }
});

test('a self-signed certificate fails with cert-invalid until the user trusts it', async () => {
  const certDir = join(root, 'tls');
  mkdirSync(certDir);
  const server = await serve(
    startHttpsServer(
      (_request, response) => reply(response, 200, 'secure-hello'),
      selfSignedCertificate(certDir),
    ),
  );
  const { app, page } = await launch();
  try {
    const tab = await openRequestTab(page);
    await tab.getByLabel('URL', { exact: true }).fill(`${server.origin}/hello`);
    await tab.getByRole('button', { name: 'Send', exact: true }).click();

    await expect(tab.getByText(/^The certificate of 127\.0\.0\.1 is not valid/)).toBeVisible();
    await expect(tab.getByText('Fingerprint (SHA-256)')).toBeVisible();
    expect(server.requests).toHaveLength(0);
    expect(await invoke(page, 'api:cert:trusted')).toEqual([]);

    await tab.getByRole('button', { name: 'Trust this certificate...' }).click();
    await expect(tab.locator('.kd-api-response-head')).toContainText('200');
    expect(server.requests).toHaveLength(1);
    const boxes = await messageBoxes(app);
    expect(boxes).toHaveLength(1);
    expect(boxes[0]?.message).toBe('Trust this certificate for 127.0.0.1?');
    expect(await invoke(page, 'api:cert:trusted')).toEqual([
      { hostname: '127.0.0.1', fingerprint256: expect.stringMatching(/^sha256\//) },
    ]);
  } finally {
    await app.close();
  }
});

test('a secret sent to an echo endpoint is in no file, history entry or log in plain text', async () => {
  test.skip(noOsKeyStore, noOsKeyStoreReason);
  test.setTimeout(90_000);
  const secret = `e2e-Secret-${randomUUID()}`;
  const echo = await serve(
    startHttpServer((request, response) =>
      reply(response, 200, JSON.stringify({ headers: request.headers }), {
        'Content-Type': 'application/json',
      }),
    ),
  );
  const collectionDir = join(root, 'collection');
  mkdirSync(collectionDir);
  const { app, page } = await launch();
  let closed = false;
  try {
    const tab = await openRequestTab(page);
    await setOpenPath(app, collectionDir);
    await tab.getByRole('button', { name: 'New...' }).click();
    const dialog = tab.getByRole('dialog');
    await dialog.getByLabel('Name').fill('E2E collection');
    await dialog.getByRole('button', { name: 'Choose folder' }).click();
    await expect(tab.getByLabel('Collection or scratch')).toHaveValue(/[0-9a-f-]{36}/);
    expect(existsSync(join(collectionDir, 'boafodesk-collection.json'))).toBe(true);

    await saveBearerSecret(tab, secret);
    await addHeader(tab, 1, 'X-Echo-Secret', '{{secret:auth-token}}');
    await tab.getByLabel('URL', { exact: true }).fill(`${echo.origin}/echo`);
    await tab.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(tab.locator('.kd-api-response-head')).toContainText('200');
    // The echo proves the secret went out. The tab shows it but never stores it.
    await expect(tab.locator('.kd-api-body')).toContainText(secret);
    expect(echo.requests[0]?.headers['authorization']).toBe(`Bearer ${secret}`);

    await tab.getByRole('button', { name: 'Save to collection' }).click();
    await expect(tab.getByText('Saved "New request".')).toBeVisible();

    const history = JSON.stringify(await invoke(page, 'api:history:list'));
    expect(history).toContain('{{secret:auth-token}}');
    expect(history).not.toContain(secret);

    // Quitting writes the session state.
    await app.close();
    closed = true;

    const needles = [secret, Buffer.from(secret).toString('base64'), encodeURIComponent(secret)];
    const files = [...filesUnder(userData), ...filesUnder(collectionDir)];
    expect(files.some((path) => path.endsWith('.request.json'))).toBe(true);
    for (const path of files) {
      const bytes = readFileSync(path);
      for (const needle of needles) {
        expect(bytes.includes(needle), `${path} holds the secret`).toBe(false);
      }
    }
    const logText = logs.join('');
    for (const needle of needles) expect(logText).not.toContain(needle);
  } finally {
    if (!closed) await app.close();
  }
});

test('a 50 MB response streams to a spool file without freezing the window', async () => {
  test.setTimeout(90_000);
  const size = 50 * MIB;
  let finished = false;
  const server = await serve(
    startHttpServer((_request, response) => {
      response.writeHead(200, { 'Content-Type': 'text/plain', 'Content-Length': String(size) });
      const chunk = Buffer.alloc(MIB, 'a');
      let sent = 0;
      const next = (): void => {
        if (response.destroyed) return;
        if (sent >= size) {
          finished = true;
          response.end();
          return;
        }
        sent += chunk.length;
        response.write(chunk);
        setTimeout(next, 60);
      };
      next();
    }),
  );
  const { app, page } = await launch();
  try {
    const tab = await openRequestTab(page);
    await tab.getByLabel('URL', { exact: true }).fill(`${server.origin}/big`);
    await tab.getByRole('button', { name: 'Send', exact: true }).click();

    const latencies: number[] = [];
    await expect.poll(() => server.requests.length).toBe(1);
    while (!finished) {
      latencies.push(await probe(page, 1000));
      await new Promise((done) => setTimeout(done, 100));
    }
    expect(latencies.length).toBeGreaterThan(5);
    expect(Math.max(...latencies)).toBeLessThan(1000);

    await expect(tab.getByText(/^The body is large \(.+\) and is not shown\.$/)).toBeVisible({
      timeout: 30_000,
    });
    const spoolDir = join(userData, 'apiclient', 'spool');
    const spooled = readdirSync(spoolDir);
    expect(spooled).toHaveLength(1);
    expect(statSync(join(spoolDir, spooled[0] ?? '')).size).toBe(size);

    await page.getByRole('tab', { name: /^New request/ }).click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Close', exact: true }).click();
    await expect(page.locator('[data-tab-kind="api-request"]')).toHaveCount(0);
    await expect.poll(() => readdirSync(spoolDir)).toEqual([]);
  } finally {
    await app.close();
  }
});

test('Cancel stops a slow request and the server sees the connection close', async () => {
  const server = await serve(
    startHttpServer((_request, response) => {
      response.writeHead(200, { 'Content-Type': 'text/plain' });
      // Never ends: only Cancel finishes this request.
      response.write('partial');
    }),
  );
  const { app, page } = await launch();
  try {
    const tab = await openRequestTab(page);
    await tab.getByLabel('URL', { exact: true }).fill(`${server.origin}/slow`);
    await tab.getByRole('button', { name: 'Send', exact: true }).click();
    await expect.poll(() => server.requests.length).toBe(1);
    const cancel = tab.getByRole('button', { name: 'Cancel', exact: true });
    await expect(cancel).toBeVisible();
    await cancel.click();

    await expect(tab.getByText('The request was cancelled.')).toBeVisible();
    await expect.poll(() => server.requests[0]?.aborted, { timeout: 10_000 }).toBe(true);
    await expect(tab.getByRole('button', { name: 'Send', exact: true })).toBeEnabled();
  } finally {
    await app.close();
  }
});

test('a YAML alias bomb fails with a spec error and the app stays responsive', async () => {
  const { app, page } = await launch();
  try {
    const tab = await openSpecFile(app, page, join(FIXTURES, 'alias-bomb.yaml'));
    await expect(tab.getByText('The spec uses more than 100 YAML aliases.')).toBeVisible();
    expect(await probe(page, 1000)).toBeLessThan(1000);

    await setOpenPath(app, join(FIXTURES, 'openapi-3.0.yaml'));
    await tab.getByRole('button', { name: 'Open file...' }).click();
    await expect(tab.locator('details[data-key="get /orders"]')).toBeVisible();
  } finally {
    await app.close();
  }
});
