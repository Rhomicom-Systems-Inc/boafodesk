import { realpath } from 'node:fs/promises';
import AxeBuilder from '@axe-core/playwright';
import { expect, openFromNewMenu, test, wcagTags, workbenchAction } from './fixtures';

test.describe('app shell', () => {
  test('shows the app info', async ({ electronApp, page }) => {
    const info = await electronApp.evaluate(({ app }) => ({
      version: app.getVersion(),
      platform: process.platform,
      arch: process.arch,
    }));

    await expect(page.getByRole('heading', { level: 1, name: 'Boafodesk' })).toBeVisible();
    await expect(page.locator('.kd-toolbar')).toHaveCount(0);
    await expect(page.getByRole('toolbar', { name: 'Workbench' })).toBeVisible();
    await expect(page.getByRole('contentinfo')).toBeVisible();
    await expect(page.getByRole('contentinfo')).not.toContainText(`${info.platform}/${info.arch}`);
    await expect(page).toHaveTitle(/Boafodesk$/);
    // The dock keeps an empty live region for its own announcements.
    await expect(page.getByRole('alert').filter({ hasText: /\S/ })).toHaveCount(0);

    // Wait for initial restore/startup tab before switching to Settings so it stays active.
    await expect(page.getByRole('tab').first()).toBeVisible();
    await page.getByRole('button', { name: 'Open settings' }).click();
    await expect(page).toHaveTitle('Settings · Boafodesk');
    await expect(page.locator('.kd-settings-about-info')).toContainText(
      `${info.version} · ${info.platform}/${info.arch} · window `,
    );
  });

  test('uses the user-data folder of the test', async ({ electronApp, userDataDir }) => {
    const actual = await electronApp.evaluate(({ app }) => app.getPath('userData'));
    expect(await realpath(actual)).toBe(await realpath(userDataDir));
  });

  test('gives the renderer no Node.js access', async ({ page }) => {
    const types = await page.evaluate(() => ({
      require: typeof (globalThis as Record<string, unknown>)['require'],
      process: typeof (globalThis as Record<string, unknown>)['process'],
      module: typeof (globalThis as Record<string, unknown>)['module'],
      buffer: typeof (globalThis as Record<string, unknown>)['Buffer'],
    }));

    expect(types).toEqual({
      require: 'undefined',
      process: 'undefined',
      module: 'undefined',
      buffer: 'undefined',
    });
  });

  test('denies window.open', async ({ electronApp, page }) => {
    await electronApp.evaluate(({ shell }) => {
      const opened: string[] = [];
      (globalThis as Record<string, unknown>)['e2eOpenedExternally'] = opened;
      shell.openExternal = (url: string) => {
        opened.push(url);
        return Promise.resolve();
      };
    });

    const results = await page.evaluate(() =>
      ['about:blank', 'file:///etc/hosts', 'https://example.com/docs', location.href].map(
        (url) => window.open(url) === null,
      ),
    );
    expect(results).toEqual([true, true, true, true]);

    // Only the web link is handed to the system browser. Nothing opens in the app.
    await expect
      .poll(() =>
        electronApp.evaluate(() => (globalThis as Record<string, unknown>)['e2eOpenedExternally']),
      )
      .toEqual(['https://example.com/docs']);
    expect(electronApp.windows()).toHaveLength(1);
    expect(
      await electronApp.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length),
    ).toBe(1);
  });

  test('blocks navigation away from the app', async ({ electronApp, page }) => {
    const appUrl = page.url();
    expect(appUrl).toMatch(/^file:\/\/\/.*\/out\/renderer\/index\.html$/);

    await electronApp.evaluate(({ BrowserWindow }) => {
      const log = { started: [] as string[], committed: [] as string[] };
      (globalThis as Record<string, unknown>)['e2eNavigations'] = log;
      const [win] = BrowserWindow.getAllWindows();
      win?.webContents.on('did-start-navigation', (event) => {
        log.started.push(event.url);
      });
      win?.webContents.on('did-frame-navigate', (_event, url) => {
        log.committed.push(url);
      });
    });
    const navigations = () =>
      electronApp.evaluate(
        () =>
          (globalThis as Record<string, unknown>)['e2eNavigations'] as {
            started: string[];
            committed: string[];
          },
      );

    await page.evaluate(() => {
      location.href = 'https://example.com/';
    });

    // The attempt reaches main, where it is cancelled before anything loads.
    await expect.poll(async () => (await navigations()).started).toEqual(['https://example.com/']);
    await page.waitForTimeout(500);
    expect((await navigations()).committed).toEqual([]);

    // Playwright keeps waiting for the cancelled navigation, so ask main what the window shows.
    const after = await electronApp.evaluate(async ({ BrowserWindow }) => {
      const [win] = BrowserWindow.getAllWindows();
      return {
        url: win?.webContents.getURL(),
        heading: (await win?.webContents.executeJavaScript(
          "document.querySelector('h1')?.textContent",
        )) as unknown,
      };
    });
    expect(after).toEqual({ url: appUrl, heading: 'Boafodesk' });
  });

  test('rejects IPC with a bad payload or an unknown channel', async ({ page }) => {
    const outcome = await page.evaluate(async () => {
      const { boafodesk: api } = window as unknown as {
        boafodesk: { invoke(channel: string, request?: unknown): Promise<unknown> };
      };
      const message = (call: Promise<unknown>) =>
        call.then(
          () => 'resolved',
          (error: unknown) => (error instanceof Error ? error.message : String(error)),
        );
      return {
        badPayload: await message(api.invoke('app:info', { unexpected: true })),
        unknownChannel: await message(api.invoke('not:a-channel')),
        good: await message(api.invoke('app:info')),
      };
    });

    expect(outcome.badPayload).toContain('Invalid request for app:info');
    expect(outcome.badPayload).not.toMatch(/zod|at .*\.js|\/out\//i);
    expect(outcome.unknownChannel).toBe('Unknown IPC channel');
    expect(outcome.good).toBe('resolved');
  });

  test('has no WCAG 2.1 AA violations', async ({ page }) => {
    await expect(page.getByRole('toolbar', { name: 'Workbench' })).toBeVisible();
    await expect(page.getByRole('contentinfo')).toBeVisible();

    const results = await new AxeBuilder({ page })
      .withTags(wcagTags)
      // The default mode opens a blank page to finish the run, which Electron cannot do.
      .setLegacyMode(true)
      .analyze();

    expect(results.passes.length).toBeGreaterThan(0);
    expect(results.violations).toEqual([]);
  });

  test('New menus in the Activity Bar and Tab Bar open tabs, toggle cleanly, and fit at 640x480', async ({
    page,
  }) => {
    await expect(page.getByRole('tab').first()).toBeVisible();
    await page.setViewportSize({ width: 640, height: 480 });

    // Activity Bar New menu opens, fits in 640x480, passes axe, toggles closed, and opens a tab.
    const activityNew = workbenchAction(page, 'New');
    await activityNew.click();
    const activityMenu = page.getByRole('menu', { name: 'New tab' });
    await expect(activityMenu).toBeVisible();
    const activityBox = await activityMenu.boundingBox();
    expect(activityBox).not.toBeNull();
    expect(activityBox!.x).toBeGreaterThanOrEqual(0);
    expect(activityBox!.y).toBeGreaterThanOrEqual(0);
    expect(activityBox!.x + activityBox!.width).toBeLessThanOrEqual(640);
    expect(activityBox!.y + activityBox!.height).toBeLessThanOrEqual(480);

    const activityAxe = await new AxeBuilder({ page })
      .withTags(wcagTags)
      .setLegacyMode(true)
      .analyze();
    expect(activityAxe.violations).toEqual([]);

    // Clicking the trigger while open closes the menu instead of reopening it.
    await activityNew.click();
    await expect(activityMenu).toHaveCount(0);

    await openFromNewMenu(page, 'Markdown');
    await expect(page.locator('[data-tab-kind="markdown"]:visible')).toBeVisible();

    // Tab Bar "+" menu opens, fits in 640x480, passes axe, toggles closed, and opens a tab.
    const tabBarNew = page.getByRole('button', { name: 'New tab', exact: true });
    await tabBarNew.click();
    const tabBarMenu = page.getByRole('menu', { name: 'New tab' });
    await expect(tabBarMenu).toBeVisible();
    const tabBarBox = await tabBarMenu.boundingBox();
    expect(tabBarBox).not.toBeNull();
    expect(tabBarBox!.x).toBeGreaterThanOrEqual(0);
    expect(tabBarBox!.y).toBeGreaterThanOrEqual(0);
    expect(tabBarBox!.x + tabBarBox!.width).toBeLessThanOrEqual(640);
    expect(tabBarBox!.y + tabBarBox!.height).toBeLessThanOrEqual(480);

    const tabBarAxe = await new AxeBuilder({ page })
      .withTags(wcagTags)
      .setLegacyMode(true)
      .analyze();
    expect(tabBarAxe.violations).toEqual([]);

    await tabBarNew.click();
    await expect(tabBarMenu).toHaveCount(0);

    await tabBarNew.click();
    await tabBarMenu.getByRole('menuitem', { name: 'Code file', exact: true }).click();
    await expect(page.locator('[data-tab-kind="code"]:visible .cm-content')).toBeVisible();
  });
});
