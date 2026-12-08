import { z } from 'zod';
import {
  SETTING_KEYS,
  type AppearanceState,
  type Command,
  type SettingsAccess,
  type TabContext,
  type TabInstance,
  type TabKind,
  type ThemeId,
} from '@boafodesk/contracts';
import {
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

/** A small picture of the theme, drawn with its solid colors. Decorative. */
function preview(theme: ThemeDefinition): HTMLElement {
  const tokens = resolveTokens(theme, { glass: false, highContrast: false });
  const box = el('span', 'kd-theme-preview');
  box.setAttribute('aria-hidden', 'true');
  box.dataset['themePreview'] = theme.id;
  box.style.background = tokens['window-bg'];
  box.style.borderColor = tokens['border'];
  const bar = el('span', 'kd-theme-preview-bar');
  bar.style.background = tokens['chrome-bg'];
  const surface = el('span', 'kd-theme-preview-surface');
  surface.style.background = tokens['surface-bg'];
  const line = el('span', 'kd-theme-preview-line');
  line.style.background = tokens['text'];
  const muted = el('span', 'kd-theme-preview-line kd-theme-preview-line-short');
  muted.style.background = tokens['text-muted'];
  const accent = el('span', 'kd-theme-preview-accent');
  accent.style.background = tokens['accent'];
  surface.append(line, muted, accent);
  box.append(bar, surface);
  return box;
}

function renderSettings(host: HTMLElement, context: TabContext): TabInstance<SettingsState> {
  const { services, t } = context;
  const settings = services.settings;
  const id = `kd-settings-${++instanceCount}`;
  const cleanups: Array<() => void> = [];

  const root = el('div', 'kd-settings');
  const heading = el('h2', 'kd-settings-title', t('title'));
  heading.id = `${id}-title`;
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
  const reopen = el('p', 'kd-settings-note', t('reopen'));
  appearance.append(appearanceHeading, group, note, reopen);

  const selectedTheme = (): ThemeDefinition =>
    getTheme(readOptional<string>(settings, SETTING_KEYS.theme) ?? '');
  const showTheme = (): void => {
    const theme = selectedTheme();
    for (const [themeId, radio] of radios) radio.checked = themeId === theme.id;
    const state = getAppearanceState();
    const reason = glassOffReason(theme, state);
    note.textContent = reason ? t(`glassOff.${reason}`) : '';
    note.hidden = reason === null;
    reopen.hidden = !(state?.reopenNeeded ?? false);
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

  root.append(heading, error, appearance, tabs);
  host.append(root);
  showTheme();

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
