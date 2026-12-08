import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { _electron as electron, expect, test, type Page } from '@playwright/test';
import { appDir, wcagTags } from './fixtures';

/**
 * M4.6 themes: each theme is picked in the Settings tab and then checked with
 * axe over a Markdown, a code, a terminal and the Settings tab. Glass is off
 * (BOAFODESK_NO_GLASS=1) so axe measures text against the solid colors it can
 * see; with glass on, the desktop behind the window is not part of the page.
 */

const THEMES = [
  { id: 'classic-dark', name: 'Classic Dark' },
  { id: 'classic-light', name: 'Classic Light' },
  { id: 'kente-night', name: 'Kente Night' },
  { id: 'dusk-glass', name: 'Dusk Glass' },
  { id: 'frost-glass', name: 'Frost Glass' },
  { id: 'emerald-glass', name: 'Emerald Glass' },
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

for (const theme of THEMES) {
  test(`${theme.name} passes axe on Markdown, code, terminal and Settings tabs`, async () => {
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

      await toolbarButton(page, 'Open settings').click();
      const settings = page.locator('[data-tab-kind="settings"]');
      await settings.getByRole('radio', { name: new RegExp(`^${theme.name}`) }).check();
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme.id);
      await expect(page.locator('html')).toHaveAttribute('data-glass', 'off');

      const results: { tab: string; axe: AxeResults }[] = [];

      await toolbarButton(page, 'New Markdown tab').click();
      await expect(page.locator('[data-tab-kind="markdown"]').first()).toBeVisible();
      results.push({ tab: 'Markdown', axe: await runAxe(page) });

      await toolbarButton(page, 'New code tab').click();
      await expect(page.locator('[data-tab-kind="code"] .cm-content').first()).toBeVisible();
      results.push({ tab: 'code', axe: await runAxe(page) });

      await toolbarButton(page, 'New Terminal').click();
      await expect(page.locator('[data-tab-kind="terminal"] .xterm').first()).toBeVisible();
      results.push({ tab: 'terminal', axe: await runAxe(page) });

      await toolbarButton(page, 'Open settings').click();
      await expect(
        settings.getByRole('radio', { name: new RegExp(`^${theme.name}`) }),
      ).toBeChecked();
      results.push({ tab: 'Settings', axe: await runAxe(page) });

      for (const { tab, axe } of results) {
        expect(axe.passes.length, `${tab} axe passes`).toBeGreaterThan(0);
        expect(axe.violations, `${tab} axe violations`).toEqual([]);
        const unsure = axe.incomplete.find((rule) => rule.id === 'color-contrast');
        if (unsure) {
          test.info().annotations.push({
            type: 'color-contrast incomplete',
            description: `${tab}: ${unsure.nodes.length} nodes. ${[
              ...new Set(unsure.nodes.map((node) => node.any[0]?.message ?? '')),
            ].join(' | ')}`,
          });
        }
      }
    } finally {
      await app.close();
      rmSync(userData, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
  });
}
