import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { _electron as electron, expect, test, type Page } from '@playwright/test';
import { appDir, wcagTags } from './fixtures';
import { assertLayoutIntegrity, assertModalIntegrity } from './layout-checks';

/**
 * M4.6 themes: each theme is checked across all 8 tab kinds (Markdown, Code,
 * Terminal, SSH profile & session, Transfer, Speed, IP Scanner, Settings) plus
 * a representative modal dialog, in both normal and high-contrast modes, using
 * axe-core and live layout integrity checks at 1280x800 and 640x480. Glass is
 * off (BOAFODESK_NO_GLASS=1) so axe measures text against solid colors.
 */

const THEMES = [
  { id: 'classic-dark', name: 'Classic Dark' },
  { id: 'classic-light', name: 'Classic Light' },
  { id: 'kente-night', name: 'Kente Night' },
  { id: 'dusk-glass', name: 'Dusk Glass' },
  { id: 'frost-glass', name: 'Frost Glass' },
  { id: 'emerald-glass', name: 'Emerald Glass' },
] as const;

const EXPECTED_TAB_KINDS = [
  'code',
  'dashboard',
  'markdown',
  'scanner',
  'settings',
  'ssh',
  'ssh-profile',
  'terminal',
  'transfer',
] as const;

type AxeResults = Awaited<ReturnType<AxeBuilder['analyze']>>;

async function runAxe(page: Page): Promise<AxeResults> {
  return (
    new AxeBuilder({ page })
      .withTags(wcagTags)
      // The default mode opens a blank page to finish the run, which Electron cannot do.
      .setLegacyMode(true)
      .analyze()
  );
}

function toolbarButton(page: Page, name: string) {
  return page.getByRole('toolbar').getByRole('button', { name, exact: true });
}

function assertCleanAxe(label: string, axe: AxeResults): void {
  expect(axe.passes.length, `${label} axe passes`).toBeGreaterThan(0);
  expect(axe.violations, `${label} axe violations`).toEqual([]);
  const unsure = axe.incomplete.find((rule) => rule.id === 'color-contrast');
  if (unsure) {
    test.info().annotations.push({
      type: 'color-contrast incomplete',
      description: `${label}: ${unsure.nodes.length} nodes. ${[
        ...new Set(unsure.nodes.map((node) => node.any[0]?.message ?? '')),
      ].join(' | ')}`,
    });
  }
}

async function openAllTabKinds(page: Page): Promise<void> {
  await expect(page.locator('[data-tab-kind="dashboard"]').first()).toBeVisible();

  await toolbarButton(page, 'New Markdown tab').click();
  await expect(page.locator('[data-tab-kind="markdown"]:visible')).toBeVisible();

  await toolbarButton(page, 'New code tab').click();
  await expect(page.locator('[data-tab-kind="code"]:visible .cm-content')).toBeVisible();

  await toolbarButton(page, 'New Terminal').click();
  await expect(page.locator('[data-tab-kind="terminal"]:visible .xterm')).toBeVisible();

  await toolbarButton(page, 'New SSH session').click();
  await expect(page.locator('[data-tab-kind="ssh-profile"]:visible')).toBeVisible();

  await toolbarButton(page, 'SSH: Quick connect').click();
  const quickPickInput = page.getByRole('combobox', {
    name: 'Type user@host:port, a host alias or a session name',
  });
  await expect(quickPickInput).toBeVisible();
  await quickPickInput.fill('tester@127.0.0.1:1');
  await expect(page.getByRole('option', { name: /tester@127\.0\.0\.1:1/ })).toBeVisible();
  await quickPickInput.press('Enter');
  await expect(page.locator('[data-tab-kind="ssh"]:visible')).toBeVisible();

  await toolbarButton(page, 'New Transfer').click();
  await expect(page.locator('[data-tab-kind="transfer"]:visible')).toBeVisible();

  await toolbarButton(page, 'New IP Scanner').click();
  await expect(page.locator('[data-tab-kind="scanner"]:visible')).toBeVisible();

  await toolbarButton(page, 'Open settings').click();
  await expect(page.locator('[data-tab-kind="settings"]:visible')).toBeVisible();
}

for (const theme of THEMES) {
  test(`${theme.name} passes axe and layout checks across all tabs and modals (normal and high contrast)`, async () => {
    test.setTimeout(120_000);
    const userData = mkdtempSync(join(tmpdir(), 'boafodesk-e2e-theme-'));
    const app = await electron.launch({
      args: ['.', `--user-data-dir=${userData}`],
      cwd: appDir,
      env: { ...process.env, BOAFODESK_NO_GLASS: '1' },
    });
    try {
      const page = await app.firstWindow();
      await page.waitForLoadState('domcontentloaded');
      await expect(toolbarButton(page, 'Open settings')).toBeVisible();

      await openAllTabKinds(page);

      const settings = page.locator('[data-tab-kind="settings"]');
      const tabs = page.getByRole('tab');
      const tabCount = await tabs.count();
      expect(tabCount).toBe(EXPECTED_TAB_KINDS.length);

      for (const contrast of ['normal', 'high'] as const) {
        if (contrast === 'normal') {
          await toolbarButton(page, 'Open settings').click();
          await settings.getByRole('radio', { name: new RegExp(`^${theme.name}`) }).check();
          await expect(page.locator('html')).toHaveAttribute('data-theme', theme.id);
          await expect(page.locator('html')).toHaveAttribute('data-glass', 'off');
          await expect(page.locator('html')).toHaveAttribute('data-contrast', 'normal');
        } else {
          await app.evaluate(({ BrowserWindow }, themeId) => {
            const [win] = BrowserWindow.getAllWindows();
            win?.webContents.send('appearance:changed', {
              themeId,
              glass: false,
              highContrast: true,
              reducedTransparency: false,
              reopenNeeded: false,
            });
          }, theme.id);
          await expect(page.locator('html')).toHaveAttribute('data-theme', theme.id);
          await expect(page.locator('html')).toHaveAttribute('data-glass', 'off');
          await expect(page.locator('html')).toHaveAttribute('data-contrast', 'high');
        }

        const seenKinds = new Set<string>();
        let speedTabIndex = -1;

        for (let i = 0; i < tabCount; i += 1) {
          const tabButton = tabs.nth(i);
          await tabButton.scrollIntoViewIfNeeded();
          await tabButton.click();
          await expect(tabButton).toHaveClass(/dv-active-tab/);
          const visibleTabs = page.locator('[data-tab-kind]:visible');
          await expect(visibleTabs).toHaveCount(1);
          const kind = await visibleTabs.first().getAttribute('data-tab-kind');
          expect(kind).toBeTruthy();
          if (kind === 'dashboard') speedTabIndex = i;
          seenKinds.add(kind!);

          const label = `${theme.id} (${contrast}) / ${kind}`;
          assertCleanAxe(label, await runAxe(page));
          await assertLayoutIntegrity(page, {
            scopeSelector: `[data-tab-kind="${kind}"]`,
          });
        }

        expect([...seenKinds].sort()).toEqual([...EXPECTED_TAB_KINDS].sort());
        expect(speedTabIndex).toBeGreaterThanOrEqual(0);

        // Verify representative modal dialog (Speed provider consent dialog).
        await tabs.nth(speedTabIndex).click();
        const speedTab = page.locator('[data-tab-kind="dashboard"]:visible');
        await speedTab.getByRole('button', { name: 'Run test', exact: true }).click();
        const modal = page.locator('[aria-modal="true"]:visible');
        await expect(modal).toBeVisible();
        assertCleanAxe(`${theme.id} (${contrast}) / modal`, await runAxe(page));
        await assertModalIntegrity(page);
      }
    } finally {
      await app.close();
      rmSync(userData, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
  });
}
