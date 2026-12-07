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
 * Hot exit: unsaved text in tabs spread over two windows survives quitting
 * and starting again, in the same windows, with the same bounds. Launches
 * the built app (run `pnpm build` first).
 */

const appDir = resolve(__dirname, '..');

interface Bounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface KentedeskWindow {
  kentedesk: {
    windowId: number;
    invoke(channel: string, request?: unknown): Promise<unknown>;
  };
}

const texts: Record<string, string> = {
  Alpha: 'First line of alpha\n  indented line\n\nlast line without newline',
  Beta: 'Beta with unicode: é ü ß 漢字 ✓\ttab\nsecond line\n',
  Gamma: 'Gamma\r\nkeeps CRLF?\nno, the textarea normalizes it\n',
};

function launch(userData: string): Promise<ElectronApplication> {
  return electron.launch({ args: ['.', `--user-data-dir=${userData}`], cwd: appDir });
}

function windowIdOf(page: Page): Promise<number> {
  return page.evaluate(() => (window as unknown as KentedeskWindow).kentedesk.windowId);
}

function textTab(title: string) {
  return {
    id: crypto.randomUUID(),
    kind: 'text',
    title,
    state: { bufferId: crypto.randomUUID() },
  };
}

async function setBounds(app: ElectronApplication, windowId: number, bounds: Bounds) {
  return app.evaluate(
    ({ BrowserWindow }, { id, bounds: wanted }) => {
      const win = BrowserWindow.fromId(id);
      if (!win) throw new Error(`No window ${id}`);
      win.setBounds(wanted);
      return win.getNormalBounds();
    },
    { id: windowId, bounds },
  );
}

function boundsOf(app: ElectronApplication, windowId: number): Promise<Bounds> {
  return app.evaluate(({ BrowserWindow }, id) => {
    const win = BrowserWindow.fromId(id);
    if (!win) throw new Error(`No window ${id}`);
    return win.getNormalBounds();
  }, windowId);
}

/** Types `text` into the text tab titled `title`, replacing what is there. */
async function fillTab(page: Page, title: string, text: string): Promise<void> {
  const tab = page.getByRole('tab', { name: new RegExp(`^${title}`) });
  await tab.click();
  await expect(tab).toHaveAttribute('aria-selected', 'true');
  const editor = page.getByRole('textbox', { name: 'Text editor' });
  await expect(editor).toBeEnabled();
  await editor.fill(text);
  await expect(
    page.getByRole('tab', { name: new RegExp(`^${title}`) }).getByRole('img', {
      name: 'Unsaved changes',
    }),
  ).toBeVisible();
}

async function expectTab(page: Page, title: string, text: string): Promise<void> {
  const tab = page.getByRole('tab', { name: new RegExp(`^${title}`) });
  await tab.click();
  await expect(page.getByRole('textbox', { name: 'Text editor' })).toHaveValue(text);
  await expect(tab.getByRole('img', { name: 'Unsaved changes' })).toBeVisible();
}

/** Finds the window that shows a tab titled `title`. */
async function windowWithTab(app: ElectronApplication, title: string): Promise<Page> {
  for (const page of app.windows()) {
    if ((await page.getByRole('tab', { name: new RegExp(`^${title}`) }).count()) > 0) return page;
  }
  throw new Error(`No window shows ${title}`);
}

test('unsaved tabs in two windows come back after quitting', async () => {
  test.setTimeout(120_000);
  const userData = mkdtempSync(join(tmpdir(), 'kentedesk-e2e-'));
  let app = await launch(userData);
  try {
    const first = await app.firstWindow();
    await first.waitForLoadState('domcontentloaded');
    const firstId = await windowIdOf(first);

    // A second window with Gamma; it sends Alpha and Beta to the first window.
    const secondPromise = app.waitForEvent('window');
    await first.evaluate(
      (tabs) => (window as unknown as KentedeskWindow).kentedesk.invoke('window:create', { tabs }),
      [textTab('Gamma')],
    );
    const second = await secondPromise;
    await second.waitForLoadState('domcontentloaded');
    const secondId = await windowIdOf(second);
    await second.evaluate(
      async ({ tabs, target }) => {
        const api = (window as unknown as KentedeskWindow).kentedesk;
        for (const tab of tabs) await api.invoke('tab:transfer', { tab, targetWindowId: target });
      },
      { tabs: [textTab('Alpha'), textTab('Beta')], target: firstId },
    );

    // Transfers arrive asynchronously; each new tab takes focus when it lands.
    await expect(first.getByRole('tab', { name: /^Beta/ })).toBeVisible();
    await fillTab(first, 'Alpha', texts['Alpha']!);
    await fillTab(first, 'Beta', texts['Beta']!);
    await fillTab(second, 'Gamma', texts['Gamma']!);
    const expectedGamma = await second.getByRole('textbox', { name: 'Text editor' }).inputValue();

    const firstBounds = await setBounds(app, firstId, { x: 80, y: 90, width: 900, height: 640 });
    const secondBounds = await setBounds(app, secondId, {
      x: 220,
      y: 160,
      width: 820,
      height: 600,
    });

    await app.close();

    app = await launch(userData);
    await app.firstWindow();
    await expect.poll(() => app.windows().length, { timeout: 20_000 }).toBe(2);
    for (const page of app.windows()) await page.waitForLoadState('domcontentloaded');

    const restoredFirst = await windowWithTab(app, 'Alpha');
    const restoredSecond = await windowWithTab(app, 'Gamma');
    expect(restoredFirst).not.toBe(restoredSecond);

    await expect(restoredFirst.locator('[data-tab-kind="text"]')).toHaveCount(2);
    await expect(restoredSecond.locator('[data-tab-kind="text"]')).toHaveCount(1);
    await expectTab(restoredFirst, 'Alpha', texts['Alpha']!);
    await expectTab(restoredFirst, 'Beta', texts['Beta']!);
    await expectTab(restoredSecond, 'Gamma', expectedGamma);

    expect(await boundsOf(app, await windowIdOf(restoredFirst))).toEqual(firstBounds);
    expect(await boundsOf(app, await windowIdOf(restoredSecond))).toEqual(secondBounds);
  } finally {
    await app.close();
    rmSync(userData, { recursive: true, force: true });
  }
});
