// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  AppearanceState,
  BoafodeskApi,
  SettingsAccess,
  TabContext,
  WorkbenchServices,
} from '@boafodesk/contracts';
import { connectAppearance, getTheme } from '@boafodesk/ui';
import {
  glassOffReason,
  openSettingsCommand,
  settingsKind,
  transparencyOffReason,
} from './settings-tab';

class FakeSettings implements SettingsAccess {
  readonly values = new Map<string, unknown>();
  private readonly listeners = new Map<string, Set<(value: unknown) => void>>();
  failNext = false;
  get<T>(key: string): T {
    if (!this.values.has(key)) throw new Error(`Unknown setting: ${key}`);
    return this.values.get(key) as T;
  }
  async set(key: string, value: unknown): Promise<void> {
    if (this.failNext) {
      this.failNext = false;
      throw new Error('refused');
    }
    this.values.set(key, value);
    for (const listener of this.listeners.get(key) ?? []) listener(value);
  }
  onChange(key: string, listener: (value: unknown) => void): () => void {
    const set = this.listeners.get(key) ?? new Set();
    set.add(listener);
    this.listeners.set(key, set);
    return () => set.delete(listener);
  }
}

function render(values: Record<string, unknown> = { 'ui.theme': 'classic-dark' }) {
  const settings = new FakeSettings();
  for (const [key, value] of Object.entries(values)) settings.values.set(key, value);
  const services = {
    settings,
    translate: (key: string) => key,
  } as unknown as WorkbenchServices;
  const context = {
    tabId: 't1',
    services,
    t: (key: string, values?: Record<string, string | number>) =>
      values ? `${key} ${JSON.stringify(values)}` : key,
    setTitle: vi.fn(),
    setDirty: vi.fn(),
    symbolsChanged: vi.fn(),
    stateChanged: vi.fn(),
  } as TabContext;
  const host = document.createElement('div');
  document.body.append(host);
  const instance = settingsKind.render(host, settingsKind.create(), context);
  const radios = [...host.querySelectorAll<HTMLInputElement>('input[type=radio]')];
  const note = host.querySelector<HTMLElement>('[role=status]');
  return { host, settings, instance, radios, note };
}

async function paint(state: Partial<AppearanceState>): Promise<void> {
  const full: AppearanceState = {
    themeId: 'classic-dark',
    glass: false,
    highContrast: false,
    reducedTransparency: false,
    material: false,
    materialAvailable: true,
    transparency: null,
    surfaceTransparency: null,
    ...state,
  };
  const api = {
    invoke: () => Promise.resolve(full),
    on: () => () => undefined,
  } as unknown as BoafodeskApi;
  await connectAppearance(api).ready;
}

afterEach(() => {
  delete (window as { boafodesk?: unknown }).boafodesk;
  document.body.replaceChildren();
});

describe('settings tab', () => {
  it('renders the brand mark, upgraded theme previews, and About fallback when IPC is absent', () => {
    const { host } = render();
    const logo = host.querySelector<HTMLImageElement>('img.kd-settings-logo');
    expect(logo).not.toBeNull();
    expect(logo?.getAttribute('src')?.startsWith('data:image/svg+xml;')).toBe(true);
    expect(
      host.querySelector('[data-theme-preview="kente-night"] .kd-theme-preview-kente'),
    ).not.toBeNull();
    expect(host.querySelectorAll('.kd-theme-preview-tab')).toHaveLength(6);
    expect(host.querySelectorAll('.kd-theme-preview-terminal')).toHaveLength(6);
    expect(host.querySelector('.kd-settings-about-info')?.textContent).toBe('aboutUnavailable');
  });

  it('shows build details in the About section when app:info resolves', async () => {
    (window as { boafodesk?: unknown }).boafodesk = {
      windowId: 2,
      invoke: vi.fn(async (channel: string) => {
        if (channel === 'app:info') {
          return { version: '0.7.1', platform: 'darwin', arch: 'arm64' };
        }
        return undefined;
      }),
    };
    const { host } = render();
    await vi.waitFor(() => {
      expect(host.querySelector('.kd-settings-about-info')?.textContent).toContain(
        '"version":"0.7.1"',
      );
    });
  });

  it('shows one radio button per theme, named and checked from the setting', () => {
    const { radios, host } = render({ 'ui.theme': 'kente-night' });
    expect(radios.map((radio) => radio.value)).toEqual([
      'classic-dark',
      'classic-light',
      'kente-night',
      'dusk-glass',
      'frost-glass',
      'emerald-glass',
    ]);
    expect(new Set(radios.map((radio) => radio.name)).size).toBe(1);
    expect(radios.filter((radio) => radio.checked).map((radio) => radio.value)).toEqual([
      'kente-night',
    ]);
    const labels = [...host.querySelectorAll('.kd-theme-card')].map((card) => card.textContent);
    expect(labels[0]).toContain('settings:themes.classicDark');
    expect(host.querySelector('legend')?.textContent).toBe('theme');
  });

  it('saves the chosen theme and follows changes made elsewhere', async () => {
    const { radios, settings } = render();
    radios[3]?.click();
    await Promise.resolve();
    expect(settings.values.get('ui.theme')).toBe('dusk-glass');

    await settings.set('ui.theme', 'classic-light');
    expect(radios.find((radio) => radio.checked)?.value).toBe('classic-light');
  });

  it('reports a setting main refused', async () => {
    const { radios, settings, host } = render();
    settings.failNext = true;
    radios[1]?.click();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(host.querySelector('[role=alert]')?.textContent).toContain('refused');
  });

  it('explains why a glass theme looks solid', async () => {
    const { note, settings } = render({ 'ui.theme': 'frost-glass' });
    await paint({ themeId: 'frost-glass', glass: false, reducedTransparency: true });
    expect(note?.hidden).toBe(false);
    expect(note?.textContent).toBe('glassOff.reducedTransparency');

    await paint({ themeId: 'frost-glass', glass: true });
    expect(note?.hidden).toBe(true);

    await settings.set('ui.theme', 'classic-dark');
    await paint({ themeId: 'classic-dark' });
    expect(note?.hidden).toBe(true);
  });

  it('edits the tab layout settings when they exist', async () => {
    const { host, settings } = render({
      'ui.theme': 'classic-dark',
      'workspace.tabs.wrap': false,
      'workspace.tabs.maxRows': 3,
    });
    const box = host.querySelector<HTMLInputElement>('input[type=checkbox]');
    const rows = host.querySelector<HTMLInputElement>('input[type=number]');
    expect(rows?.disabled).toBe(true);
    box?.click();
    await Promise.resolve();
    expect(settings.values.get('workspace.tabs.wrap')).toBe(true);
    expect(rows?.disabled).toBe(false);

    if (!rows) throw new Error('no rows input');
    rows.value = '5';
    rows.dispatchEvent(new Event('change'));
    await Promise.resolve();
    expect(settings.values.get('workspace.tabs.maxRows')).toBe(5);
    rows.value = '40';
    rows.dispatchEvent(new Event('change'));
    expect(settings.values.get('workspace.tabs.maxRows')).toBe(5);
    expect(rows.value).toBe('5');
  });

  it('edits the shared file tab setting and follows changes made elsewhere', async () => {
    const { host, settings } = render({
      'ui.theme': 'classic-dark',
      'workspace.tabs.preview': true,
    });
    const box = host.querySelector<HTMLInputElement>('input[type=checkbox]');
    expect(box?.parentElement?.textContent).toBe('tabsPreview');
    expect(box?.checked).toBe(true);
    box?.click();
    await Promise.resolve();
    expect(settings.values.get('workspace.tabs.preview')).toBe(false);

    await settings.set('workspace.tabs.preview', true);
    expect(box?.checked).toBe(true);
  });

  it('edits the automatic update setting and follows changes made elsewhere', async () => {
    const { host, settings } = render({ 'ui.theme': 'classic-dark', 'updates.enabled': true });
    const box = host.querySelector<HTMLInputElement>('input[type=checkbox]');
    expect(box?.parentElement?.textContent).toBe('updatesAuto');
    expect(box?.checked).toBe(true);
    box?.click();
    await Promise.resolve();
    expect(settings.values.get('updates.enabled')).toBe(false);

    await settings.set('updates.enabled', true);
    expect(box?.checked).toBe(true);
  });

  it('edits the recently opened files setting and follows changes made elsewhere', async () => {
    const { host, settings } = render({ 'ui.theme': 'classic-dark', 'files.recentEnabled': true });
    const box = host.querySelector<HTMLInputElement>('input[type=checkbox]');
    expect(box?.parentElement?.textContent).toBe('recentFiles');
    expect(box?.checked).toBe(true);
    box?.click();
    await Promise.resolve();
    expect(settings.values.get('files.recentEnabled')).toBe(false);

    await settings.set('files.recentEnabled', true);
    expect(box?.checked).toBe(true);
    expect(render().host.textContent).not.toContain('recentFiles');
  });

  it('edits the recent addresses setting and follows changes made elsewhere', async () => {
    const { host, settings } = render({ 'ui.theme': 'classic-dark', 'links.recentEnabled': true });
    const box = host.querySelector<HTMLInputElement>('input[type=checkbox]');
    expect(box?.parentElement?.textContent).toBe('recentAddresses');
    expect(box?.checked).toBe(true);
    box?.click();
    await Promise.resolve();
    expect(settings.values.get('links.recentEnabled')).toBe(false);

    await settings.set('links.recentEnabled', true);
    expect(box?.checked).toBe(true);
    expect(render().host.textContent).not.toContain('recentAddresses');
  });

  it('leaves out the updates section when the setting is not registered', () => {
    const { host } = render();
    expect(host.textContent).not.toContain('updatesAuto');
  });

  it('says so when the tab layout settings are not registered', () => {
    const { host } = render();
    expect(host.querySelector('input[type=checkbox]')).toBeNull();
    expect(host.textContent).toContain('tabsUnavailable');
  });

  it('saves the transparency after the slider settles and resets to the theme default', async () => {
    vi.useFakeTimers();
    try {
      const { host, settings } = render({ 'ui.theme': 'classic-dark', 'ui.transparency': null });
      await paint({});
      const slider = host.querySelector<HTMLInputElement>('input[type=range]');
      const value = host.querySelector('output');
      const reset = [...host.querySelectorAll('button')].find(
        (b) => b.textContent === 'transparencyReset',
      );
      if (!slider || !reset) throw new Error('no transparency controls');
      expect(value?.textContent).toBe('transparencyThemeDefault');
      expect(reset.disabled).toBe(true);
      slider.value = '20';
      slider.dispatchEvent(new Event('input'));
      slider.value = '35';
      slider.dispatchEvent(new Event('input'));
      expect(settings.values.get('ui.transparency')).toBeNull();
      await vi.advanceTimersByTimeAsync(200);
      expect(settings.values.get('ui.transparency')).toBe(35);
      expect(value?.textContent).toBe('transparencyValue {"value":35}');
      expect(reset.disabled).toBe(false);

      reset.click();
      await vi.advanceTimersByTimeAsync(0);
      expect(settings.values.get('ui.transparency')).toBeNull();
      expect(slider.value).toBe('0');
    } finally {
      vi.useRealTimers();
    }
  });

  it('saves the content transparency and resets it to half of the background', async () => {
    vi.useFakeTimers();
    try {
      const { host, settings } = render({
        'ui.theme': 'classic-dark',
        'ui.transparency': 40,
        'ui.surfaceTransparency': null,
      });
      await paint({});
      const slider = host.querySelectorAll<HTMLInputElement>('input[type=range]')[1];
      const value = host.querySelectorAll('output')[1];
      const reset = [...host.querySelectorAll('button')].find(
        (b) => b.textContent === 'surfaceTransparencyReset',
      );
      if (!slider || !reset) throw new Error('no content transparency controls');
      expect(value?.textContent).toBe('surfaceTransparencyDefault');
      expect(reset.disabled).toBe(true);
      slider.value = '70';
      slider.dispatchEvent(new Event('input'));
      await vi.advanceTimersByTimeAsync(200);
      expect(settings.values.get('ui.surfaceTransparency')).toBe(70);
      expect(settings.values.get('ui.transparency')).toBe(40);
      expect(value?.textContent).toBe('transparencyValue {"value":70}');

      reset.click();
      await vi.advanceTimersByTimeAsync(0);
      expect(settings.values.get('ui.surfaceTransparency')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('disables both transparency sliders where the window cannot show them', async () => {
    const { host } = render({
      'ui.theme': 'classic-dark',
      'ui.transparency': null,
      'ui.surfaceTransparency': null,
    });
    const sliders = [...host.querySelectorAll<HTMLInputElement>('input[type=range]')];
    expect(sliders).toHaveLength(2);
    await paint({ materialAvailable: false });
    expect(sliders.every((slider) => slider.disabled)).toBe(true);
    expect(host.textContent?.split('transparencyOff.unsupported')).toHaveLength(2);
    await paint({});
    expect(sliders.some((slider) => slider.disabled)).toBe(false);
  });

  it('focuses the checked theme and cleans up on dispose', () => {
    const { instance, radios, host } = render({ 'ui.theme': 'classic-light' });
    instance.focus?.();
    expect(document.activeElement).toBe(radios[1]);
    instance.dispose();
    expect(host.childElementCount).toBe(0);
  });
});

describe('glassOffReason', () => {
  const base: AppearanceState = {
    themeId: 'dusk-glass',
    glass: false,
    highContrast: false,
    reducedTransparency: false,
    material: false,
    materialAvailable: true,
    transparency: null,
    surfaceTransparency: null,
  };
  it('names the reason only for a glass theme shown solid', () => {
    expect(glassOffReason(getTheme('classic-dark'), { ...base, themeId: 'classic-dark' })).toBe(
      null,
    );
    expect(glassOffReason(getTheme('dusk-glass'), { ...base, glass: true })).toBeNull();
    expect(glassOffReason(getTheme('dusk-glass'), { ...base, highContrast: true })).toBe(
      'highContrast',
    );
    expect(glassOffReason(getTheme('dusk-glass'), base)).toBe('unsupported');
    expect(glassOffReason(getTheme('dusk-glass'), null)).toBeNull();
  });
});

describe('open settings command', () => {
  it('opens one Settings tab and focuses it after that', () => {
    const tabs: Array<{ tabId: string; kindId: string }> = [];
    const services = {
      listTabs: () => tabs,
      openTab: vi.fn((kindId: string) => {
        tabs.push({ tabId: 'new', kindId });
        return 'new';
      }),
      focusTab: vi.fn(),
    } as unknown as WorkbenchServices;
    void openSettingsCommand.run(services);
    void openSettingsCommand.run(services);
    expect(services.openTab).toHaveBeenCalledOnce();
    expect(services.focusTab).toHaveBeenCalledWith('new');
    expect(openSettingsCommand.keybinding).toBe('CmdOrCtrl+,');
  });
});

describe('transparencyOffReason', () => {
  const base: AppearanceState = {
    themeId: 'classic-dark',
    glass: false,
    highContrast: false,
    reducedTransparency: false,
    material: false,
    materialAvailable: true,
    transparency: null,
    surfaceTransparency: null,
  };
  it('names why the slider cannot work, or null', () => {
    expect(transparencyOffReason(base)).toBeNull();
    expect(transparencyOffReason(null)).toBeNull();
    expect(transparencyOffReason({ ...base, materialAvailable: false })).toBe('unsupported');
    expect(transparencyOffReason({ ...base, highContrast: true })).toBe('highContrast');
    expect(transparencyOffReason({ ...base, reducedTransparency: true })).toBe(
      'reducedTransparency',
    );
  });
});
