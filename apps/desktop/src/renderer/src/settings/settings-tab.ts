import { z } from 'zod';
import {
  LINKS_RECENT_ENABLED_KEY,
  MAX_TRANSPARENCY,
  RECENT_FILES_ENABLED_KEY,
  SETTING_KEYS,
  UPDATES_ENABLED_KEY,
  type AppearanceState,
  type BoafodeskApi,
  type Command,
  type SettingsAccess,
  type TabContext,
  type TabInstance,
  type TabKind,
  type ThemeId,
} from '@boafodesk/contracts';
import {
  BRAND_LOGO_DATA_URI,
  THEMES,
  getAppearanceState,
  getTheme,
  onAppearanceStateChange,
  resolveTokens,
  type ThemeDefinition,
} from '@boafodesk/ui';
import './settings.css';

export const SETTINGS_KIND_ID = 'settings';
export const OPEN_SETTINGS_COMMAND = 'settings.open';

const MAX_ROWS_MIN = 1;
const MAX_ROWS_MAX = 10;
const TRANSPARENCY_STEP = 5;
/** Wait this long after the slider stops before saving, so a drag is one write. */
const TRANSPARENCY_SAVE_DELAY_MS = 150;

const settingsStateSchema = z.object({});
type SettingsState = z.infer<typeof settingsStateSchema>;

let instanceCount = 0;

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/** A setting's value, or undefined when no package registered it. */
function readOptional<T>(settings: SettingsAccess, key: string): T | undefined {
  try {
    return settings.get<T>(key);
  } catch {
    return undefined;
  }
}

/** Why a glass theme shows its solid form in this window, or null. */
export function glassOffReason(
  theme: ThemeDefinition,
  state: AppearanceState | null,
): 'highContrast' | 'reducedTransparency' | 'unsupported' | null {
  if (!theme.glass || !state || state.themeId !== theme.id || state.glass) return null;
  if (state.highContrast) return 'highContrast';
  if (state.reducedTransparency) return 'reducedTransparency';
  return 'unsupported';
}

/** Why the transparency slider cannot work in this window, or null. */
export function transparencyOffReason(
  state: AppearanceState | null,
): 'highContrast' | 'reducedTransparency' | 'unsupported' | null {
  if (!state) return null;
  if (!state.materialAvailable) return 'unsupported';
  if (state.highContrast) return 'highContrast';
  if (state.reducedTransparency) return 'reducedTransparency';
  return null;
}

/** A small picture of the theme, drawn with its solid colors. Decorative. */
function preview(theme: ThemeDefinition): HTMLElement {
  const tokens = resolveTokens(theme, { glass: false, highContrast: false });
  const box = el('span', 'kd-theme-preview');
  box.setAttribute('aria-hidden', 'true');
  box.dataset['themePreview'] = theme.id;
  if (theme.glass) box.dataset['glassPreview'] = 'true';
  box.style.background = tokens['window-bg'];
  box.style.borderColor = tokens['border'];

  if (theme.id === 'kente-night') {
    box.append(el('span', 'kd-theme-preview-kente'));
  }

  const bar = el('span', 'kd-theme-preview-bar');
  bar.style.background = tokens['chrome-bg'];
  bar.style.borderBottomColor = tokens['chrome-border'];
  const tab = el('span', 'kd-theme-preview-tab');
  tab.style.background = tokens['tab-active-bg'];
  tab.style.borderBottomColor = tokens['tab-active-indicator'];
  bar.append(tab);

  const body = el('span', 'kd-theme-preview-body');
  const sidebar = el('span', 'kd-theme-preview-sidebar');
  sidebar.style.background = tokens['chrome-bg'];
  sidebar.style.borderRightColor = tokens['chrome-border'];

  const surface = el('span', 'kd-theme-preview-surface');
  surface.style.background = tokens['surface-bg'];
  const line = el('span', 'kd-theme-preview-line');
  line.style.background = tokens['text'];
  const muted = el('span', 'kd-theme-preview-line kd-theme-preview-line-short');
  muted.style.background = tokens['text-muted'];
  const accent = el('span', 'kd-theme-preview-accent');
  accent.style.background = tokens['accent'];
  surface.append(line, muted, accent);

  const terminal = el('span', 'kd-theme-preview-terminal');
  terminal.style.background = tokens['terminal-bg'];
  terminal.style.borderLeftColor = tokens['chrome-border'];
  const prompt = el('span', 'kd-theme-preview-prompt');
  prompt.style.background = tokens['accent'];
  terminal.append(prompt);

  body.append(sidebar, surface, terminal);
  box.append(bar, body);
  return box;
}

function renderSettings(host: HTMLElement, context: TabContext): TabInstance<SettingsState> {
  const { services, t } = context;
  const settings = services.settings;
  const id = `kd-settings-${++instanceCount}`;
  const cleanups: Array<() => void> = [];

  const root = el('div', 'kd-settings');
  const header = el('div', 'kd-settings-header');
  const logo = el('img', 'kd-settings-logo');
  logo.src = BRAND_LOGO_DATA_URI;
  logo.alt = '';
  logo.setAttribute('aria-hidden', 'true');
  logo.width = 32;
  logo.height = 32;
  const heading = el('h2', 'kd-settings-title', t('title'));
  heading.id = `${id}-title`;
  header.append(logo, heading);
  root.setAttribute('aria-labelledby', heading.id);
  root.setAttribute('role', 'region');
  const error = el('p', 'kd-settings-error');
  error.setAttribute('role', 'alert');
  const reportSaveError = (cause: unknown): void => {
    error.textContent = t('saveFailed', {
      message: cause instanceof Error ? cause.message : String(cause),
    });
  };
  const save = (key: string, value: unknown): void => {
    error.textContent = '';
    settings.set(key, value).catch(reportSaveError);
  };

  // Appearance: one radio button per theme, as a card with a preview.
  const appearance = el('section', 'kd-settings-section');
  const appearanceHeading = el('h3', undefined, t('appearance'));
  appearanceHeading.id = `${id}-appearance`;
  appearance.setAttribute('aria-labelledby', appearanceHeading.id);
  const group = el('fieldset', 'kd-theme-cards');
  const legend = el('legend', 'kd-settings-label', t('theme'));
  group.append(legend);
  const radios = new Map<ThemeId, HTMLInputElement>();
  for (const theme of THEMES) {
    const card = el('label', 'kd-theme-card');
    const radio = el('input');
    radio.type = 'radio';
    radio.name = `${id}-theme`;
    radio.value = theme.id;
    radio.className = 'kd-theme-radio';
    radio.addEventListener('change', () => {
      if (radio.checked) save(SETTING_KEYS.theme, theme.id);
    });
    radios.set(theme.id, radio);
    const name = el('span', 'kd-theme-name', services.translate(theme.titleKey));
    card.append(radio, preview(theme), name);
    if (theme.glass) card.append(el('span', 'kd-theme-badge', t('glass')));
    group.append(card);
  }
  const note = el('p', 'kd-settings-note');
  note.setAttribute('role', 'status');

  // Transparency: two sliders, each with null meaning its default.
  const percentSlider = (options: {
    readonly key: string;
    readonly name: string;
    readonly defaultLabel: string;
    readonly resetLabel: string;
    readonly hint: string;
  }): { row: HTMLElement; hint: HTMLElement; offNote: HTMLElement; show: () => void } => {
    const row = el('div', 'kd-settings-row kd-settings-transparency');
    const label = el('label', undefined, options.name);
    const slider = el('input');
    slider.type = 'range';
    slider.id = `${id}-${options.key}`;
    slider.className = 'kd-settings-range';
    slider.min = '0';
    slider.max = String(MAX_TRANSPARENCY);
    slider.step = String(TRANSPARENCY_STEP);
    label.htmlFor = slider.id;
    const output = el('output', 'kd-settings-value');
    output.htmlFor.add(slider.id);
    const reset = el('button', 'kd-btn', options.resetLabel);
    reset.type = 'button';
    const hint = el('p', 'kd-settings-note', options.hint);
    hint.id = `${slider.id}-hint`;
    const offNote = el('p', 'kd-settings-note');
    offNote.setAttribute('role', 'status');
    slider.setAttribute('aria-describedby', hint.id);
    row.append(label, slider, output, reset);

    const stored = (): number | null => {
      const value = readOptional<number | null>(settings, options.key);
      return typeof value === 'number' ? value : null;
    };
    const showValue = (value: number | null): void => {
      output.textContent =
        value === null ? options.defaultLabel : t('transparencyValue', { value });
      slider.setAttribute('aria-valuetext', output.textContent);
    };
    let saveTimer: ReturnType<typeof setTimeout> | null = null;
    const cancelSave = (): void => {
      if (saveTimer !== null) clearTimeout(saveTimer);
      saveTimer = null;
    };
    cleanups.push(cancelSave);
    slider.addEventListener('input', () => {
      const value = Number(slider.value);
      showValue(value);
      reset.disabled = false;
      cancelSave();
      saveTimer = setTimeout(() => {
        saveTimer = null;
        save(options.key, value);
      }, TRANSPARENCY_SAVE_DELAY_MS);
    });
    reset.addEventListener('click', () => {
      cancelSave();
      save(options.key, null);
    });
    const show = (): void => {
      if (saveTimer !== null) return;
      const value = stored();
      slider.value = String(value ?? 0);
      showValue(value);
      const reason = transparencyOffReason(getAppearanceState());
      slider.disabled = reason !== null;
      reset.disabled = reason !== null || value === null;
      offNote.textContent = reason ? t(`transparencyOff.${reason}`) : '';
      offNote.hidden = reason === null;
    };
    cleanups.push(settings.onChange(options.key, show));
    cleanups.push(onAppearanceStateChange(show));
    return { row, hint, offNote, show };
  };
  const transparencySlider = percentSlider({
    key: SETTING_KEYS.transparency,
    name: t('transparency'),
    defaultLabel: t('transparencyThemeDefault'),
    resetLabel: t('transparencyReset'),
    hint: t('transparencyHint'),
  });
  const surfaceSlider = percentSlider({
    key: SETTING_KEYS.surfaceTransparency,
    name: t('surfaceTransparency'),
    defaultLabel: t('surfaceTransparencyDefault'),
    resetLabel: t('surfaceTransparencyReset'),
    hint: t('surfaceTransparencyHint'),
  });
  appearance.append(
    appearanceHeading,
    group,
    note,
    transparencySlider.row,
    transparencySlider.hint,
    surfaceSlider.row,
    surfaceSlider.hint,
    // Both sliders stop working for the same reason, so it is shown once.
    transparencySlider.offNote,
  );

  const selectedTheme = (): ThemeDefinition =>
    getTheme(readOptional<string>(settings, SETTING_KEYS.theme) ?? '');
  const showTheme = (): void => {
    const theme = selectedTheme();
    for (const [themeId, radio] of radios) radio.checked = themeId === theme.id;
    const state = getAppearanceState();
    const reason = glassOffReason(theme, state);
    note.textContent = reason ? t(`glassOff.${reason}`) : '';
    note.hidden = reason === null;
  };
  cleanups.push(settings.onChange(SETTING_KEYS.theme, showTheme));
  cleanups.push(onAppearanceStateChange(showTheme));

  // Tabs: wrap and row limit. Another package registers them; without it
  // the section says so instead of showing controls that cannot save.
  const tabs = el('section', 'kd-settings-section');
  const tabsHeading = el('h3', undefined, t('tabs'));
  tabsHeading.id = `${id}-tabs`;
  tabs.setAttribute('aria-labelledby', tabsHeading.id);
  tabs.append(tabsHeading);
  const wrap = readOptional<boolean>(settings, SETTING_KEYS.tabsWrap);
  const maxRows = readOptional<number>(settings, SETTING_KEYS.tabsMaxRows);
  const rowsInput = el('input');
  if (wrap === undefined && maxRows === undefined) {
    tabs.append(el('p', 'kd-settings-note', t('tabsUnavailable')));
  }
  if (wrap !== undefined) {
    const row = el('label', 'kd-settings-row');
    const box = el('input');
    box.type = 'checkbox';
    box.className = 'kd-settings-check';
    box.checked = wrap === true;
    box.addEventListener('change', () => save(SETTING_KEYS.tabsWrap, box.checked));
    row.append(box, el('span', undefined, t('tabsWrap')));
    tabs.append(row);
    cleanups.push(
      settings.onChange(SETTING_KEYS.tabsWrap, (value) => {
        box.checked = value === true;
        rowsInput.disabled = !box.checked;
      }),
    );
  }
  if (maxRows !== undefined) {
    const row = el('label', 'kd-settings-row');
    rowsInput.type = 'number';
    rowsInput.className = 'kd-settings-number';
    rowsInput.min = String(MAX_ROWS_MIN);
    rowsInput.max = String(MAX_ROWS_MAX);
    rowsInput.step = '1';
    rowsInput.value = String(maxRows);
    rowsInput.disabled = wrap === false;
    rowsInput.addEventListener('change', () => {
      const value = Number(rowsInput.value);
      if (Number.isInteger(value) && value >= MAX_ROWS_MIN && value <= MAX_ROWS_MAX) {
        save(SETTING_KEYS.tabsMaxRows, value);
      } else {
        rowsInput.value = String(readOptional<number>(settings, SETTING_KEYS.tabsMaxRows) ?? '');
      }
    });
    row.append(el('span', undefined, t('tabsMaxRows')), rowsInput);
    tabs.append(row);
    cleanups.push(
      settings.onChange(SETTING_KEYS.tabsMaxRows, (value) => {
        rowsInput.value = String(value);
      }),
    );
  }
  const previewTabs = readOptional<boolean>(settings, SETTING_KEYS.tabsPreview);
  if (previewTabs !== undefined) {
    const row = el('label', 'kd-settings-row');
    const box = el('input');
    box.type = 'checkbox';
    box.className = 'kd-settings-check';
    box.checked = previewTabs;
    const hint = el('p', 'kd-settings-note', t('tabsPreviewHint'));
    hint.id = `${id}-tabs-preview-hint`;
    box.setAttribute('aria-describedby', hint.id);
    box.addEventListener('change', () => save(SETTING_KEYS.tabsPreview, box.checked));
    row.append(box, el('span', undefined, t('tabsPreview')));
    tabs.append(row, hint);
    cleanups.push(
      settings.onChange(SETTING_KEYS.tabsPreview, (value) => {
        box.checked = value === true;
      }),
    );
  }

  // Files: the recently opened list. Left out where the setting is not registered.
  const files = el('section', 'kd-settings-section');
  const recentEnabled = readOptional<boolean>(settings, RECENT_FILES_ENABLED_KEY);
  if (recentEnabled !== undefined) {
    const heading = el('h3', undefined, t('files'));
    heading.id = `${id}-files`;
    files.setAttribute('aria-labelledby', heading.id);
    const row = el('label', 'kd-settings-row');
    const box = el('input');
    box.type = 'checkbox';
    box.className = 'kd-settings-check';
    box.checked = recentEnabled !== false;
    box.setAttribute('aria-describedby', `${id}-files-hint`);
    box.addEventListener('change', () => save(RECENT_FILES_ENABLED_KEY, box.checked));
    row.append(box, el('span', undefined, t('recentFiles')));
    const hint = el('p', 'kd-settings-note', t('recentFilesHint'));
    hint.id = `${id}-files-hint`;
    files.append(heading, row, hint);
    cleanups.push(
      settings.onChange(RECENT_FILES_ENABLED_KEY, (value) => {
        box.checked = value !== false;
      }),
    );
  }

  // Connect to: the recent address list. Left out where the setting is not registered.
  const addresses = el('section', 'kd-settings-section');
  const addressesEnabled = readOptional<boolean>(settings, LINKS_RECENT_ENABLED_KEY);
  if (addressesEnabled !== undefined) {
    const heading = el('h3', undefined, t('addresses'));
    heading.id = `${id}-addresses`;
    addresses.setAttribute('aria-labelledby', heading.id);
    const row = el('label', 'kd-settings-row');
    const box = el('input');
    box.type = 'checkbox';
    box.className = 'kd-settings-check';
    box.checked = addressesEnabled !== false;
    box.setAttribute('aria-describedby', `${id}-addresses-hint`);
    box.addEventListener('change', () => save(LINKS_RECENT_ENABLED_KEY, box.checked));
    row.append(box, el('span', undefined, t('recentAddresses')));
    const hint = el('p', 'kd-settings-note', t('recentAddressesHint'));
    hint.id = `${id}-addresses-hint`;
    addresses.append(heading, row, hint);
    cleanups.push(
      settings.onChange(LINKS_RECENT_ENABLED_KEY, (value) => {
        box.checked = value !== false;
      }),
    );
  }

  // Updates: background checks. The section is left out where the setting
  // is not registered.
  const updates = el('section', 'kd-settings-section');
  const updatesEnabled = readOptional<boolean>(settings, UPDATES_ENABLED_KEY);
  if (updatesEnabled !== undefined) {
    const heading = el('h3', undefined, t('updates'));
    heading.id = `${id}-updates`;
    updates.setAttribute('aria-labelledby', heading.id);
    const row = el('label', 'kd-settings-row');
    const box = el('input');
    box.type = 'checkbox';
    box.className = 'kd-settings-check';
    box.checked = updatesEnabled !== false;
    box.setAttribute('aria-describedby', `${id}-updates-hint`);
    box.addEventListener('change', () => save(UPDATES_ENABLED_KEY, box.checked));
    row.append(box, el('span', undefined, t('updatesAuto')));
    const hint = el('p', 'kd-settings-note', t('updatesHint'));
    hint.id = `${id}-updates-hint`;
    updates.append(heading, row, hint);
    cleanups.push(
      settings.onChange(UPDATES_ENABLED_KEY, (value) => {
        box.checked = value !== false;
      }),
    );
  }

  const about = el('section', 'kd-settings-section');
  const aboutHeading = el('h3', undefined, t('about'));
  aboutHeading.id = `${id}-about`;
  about.setAttribute('aria-labelledby', aboutHeading.id);
  const aboutInfo = el('p', 'kd-settings-about-info');
  about.append(aboutHeading, aboutInfo);

  const api = (window as { boafodesk?: BoafodeskApi }).boafodesk;
  let live = true;
  cleanups.push(() => {
    live = false;
  });
  if (api) {
    api
      .invoke('app:info')
      .then((info) => {
        if (!live) return;
        aboutInfo.textContent = t('versionInfo', {
          version: info.version,
          platform: info.platform,
          arch: info.arch,
          windowId: api.windowId,
        });
      })
      .catch(() => {
        if (live) aboutInfo.textContent = t('aboutUnavailable');
      });
  } else {
    aboutInfo.textContent = t('aboutUnavailable');
  }

  root.append(header, error, appearance, tabs);
  if (recentEnabled !== undefined) root.append(files);
  if (addressesEnabled !== undefined) root.append(addresses);
  if (updatesEnabled !== undefined) root.append(updates);
  root.append(about);
  host.append(root);
  showTheme();
  transparencySlider.show();
  surfaceSlider.show();

  return {
    serialize: () => ({}),
    dispose() {
      for (const cleanup of cleanups) cleanup();
      root.remove();
    },
    focus() {
      const checked = [...radios.values()].find((radio) => radio.checked);
      (checked ?? radios.values().next().value)?.focus();
    },
  };
}

export const settingsKind: TabKind<SettingsState> = {
  id: SETTINGS_KIND_ID,
  titleKey: 'title',
  stateSchema: settingsStateSchema,
  create: () => ({}),
  restore: (saved) => settingsStateSchema.parse(saved ?? {}),
  render: (host, _state, context) => renderSettings(host, context),
};

/** Opens the Settings tab, or focuses the one this window already has. */
export const openSettingsCommand: Command = {
  id: OPEN_SETTINGS_COMMAND,
  titleKey: 'settings:open',
  keybinding: 'CmdOrCtrl+,',
  run(services) {
    const existing = services.listTabs().find((tab) => tab.kindId === SETTINGS_KIND_ID);
    if (existing) services.focusTab(existing.tabId);
    else services.openTab(SETTINGS_KIND_ID);
  },
};
