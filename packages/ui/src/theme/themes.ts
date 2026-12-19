import {
  DEFAULT_THEME_ID,
  SETTING_KEYS,
  THEME_IDS,
  themeIdSchema,
  transparencySchema,
  type SettingDefinition,
  type ThemeId,
} from '@boafodesk/contracts';
import { withAlpha } from './color';
import type { TokenName } from './tokens';

export type ThemeTokens = Readonly<Record<TokenName, string>>;

/**
 * One theme. `tokens` is the form the theme normally shows: for a glass
 * theme that is the translucent chrome over the OS material. `solid`
 * replaces the translucent tokens when the window has no material (Linux,
 * older Windows, reduced transparency, high contrast). `highContrast` is
 * laid over either form when the OS asks for high contrast.
 */
export interface ThemeDefinition {
  readonly id: ThemeId;
  /** Translation key, e.g. "settings:themes.classicDark". */
  readonly titleKey: string;
  readonly colorScheme: 'light' | 'dark';
  /** True when the chrome is translucent over a native material. */
  readonly glass: boolean;
  readonly tokens: ThemeTokens;
  readonly solid: Readonly<Partial<Record<TokenName, string>>>;
  readonly highContrast: Readonly<Partial<Record<TokenName, string>>>;
}

const darkHighContrast = {
  text: '#ffffff',
  'text-muted': '#e2e2e2',
  'tab-text': '#e2e2e2',
  'tab-active-text': '#ffffff',
  'tab-badge-text': '#ffffff',
  'terminal-fg': '#ffffff',
  border: '#c8c8c8',
  'chrome-border': '#c8c8c8',
  'input-border': '#ffffff',
  'button-border': '#ffffff',
} as const;

const lightHighContrast = {
  text: '#000000',
  'text-muted': '#2b2b2b',
  'tab-text': '#2b2b2b',
  'tab-active-text': '#000000',
  'tab-badge-text': '#000000',
  'terminal-fg': '#000000',
  border: '#4a4a4a',
  'chrome-border': '#4a4a4a',
  'input-border': '#000000',
  'button-border': '#000000',
} as const;

const classicDark: ThemeDefinition = {
  id: 'classic-dark',
  titleKey: 'settings:themes.classicDark',
  colorScheme: 'dark',
  glass: false,
  tokens: {
    'chrome-bg': '#17181b',
    'chrome-hover-bg': '#23252a',
    'chrome-active-bg': '#2e3138',
    'chrome-border': '#2e3036',
    'tab-bg': '#17181b',
    'tab-hover-bg': '#222429',
    'tab-active-bg': '#2a2c31',
    'tab-active-indicator': '#e8a317',
    'tab-text': '#a3a7ae',
    'tab-active-text': '#e7e8ea',
    'tab-badge-bg': '#34373d',
    'tab-badge-text': '#d6d8dc',
    'menu-bg': '#26282c',
    'statusbar-bg': '#17181b',
    'surface-bg': '#1e1f22',
    'surface-alt-bg': '#26282c',
    'surface-elevated-bg': '#2a2c31',
    'code-bg': '#17181b',
    'input-bg': '#141518',
    'input-border': '#737882',
    'button-bg': '#2a2c31',
    'button-hover-bg': '#34373d',
    'button-border': '#5d626b',
    'selection-bg': '#433510',
    'scrollbar-thumb': '#3f434c',
    'scrollbar-thumb-hover': '#585d68',
    text: '#e7e8ea',
    'text-muted': '#a3a7ae',
    link: '#f0b53a',
    accent: '#e8a317',
    'accent-hover': '#f2b32e',
    'on-accent': '#1a1a1a',
    'focus-ring': '#e8a317',
    border: '#2e3036',
    danger: '#ff7b72',
    warning: '#e8b04b',
    success: '#7fd18b',
    'terminal-bg': '#111214',
    'terminal-fg': '#d6d8dc',
    'terminal-accent': '#7fd18b',
    'terminal-cursor': '#d6d8dc',
    'terminal-selection': '#3a3d45',
    'window-bg': '#1e1f22',
    'overlay-bg': 'rgb(0 0 0 / 45%)',
    shadow: 'rgb(0 0 0 / 50%)',
    'mark-bg': '#5c4a12',
    'warning-bg': '#3b3220',
    'chart-download': '#6ea8fe',
    'chart-upload': '#e8a317',
    'chart-latency': '#7fd18b',
    'syntax-keyword': '#e8a76b',
    'syntax-string': '#9fcf8f',
    'syntax-number': '#d9a5e8',
    'syntax-comment': '#959dac',
    'syntax-function': '#7cb8ee',
    'syntax-definition': '#f0d58a',
    'syntax-type': '#5fcfc0',
    'syntax-property': '#b9c4d4',
    'syntax-tag': '#ee8f8f',
    'syntax-heading': '#e8c36b',
  },
  solid: {},
  highContrast: darkHighContrast,
};

const classicLight: ThemeDefinition = {
  id: 'classic-light',
  titleKey: 'settings:themes.classicLight',
  colorScheme: 'light',
  glass: false,
  tokens: {
    'chrome-bg': '#eef0f3',
    'chrome-hover-bg': '#e1e4e9',
    'chrome-active-bg': '#d5d9e0',
    'chrome-border': '#d9dde3',
    'tab-bg': '#eef0f3',
    'tab-hover-bg': '#e2e5ea',
    'tab-active-bg': '#ffffff',
    'tab-active-indicator': '#9a6400',
    'tab-text': '#5c626b',
    'tab-active-text': '#1d1f23',
    'tab-badge-bg': '#dfe3e9',
    'tab-badge-text': '#3a3f47',
    'menu-bg': '#ffffff',
    'statusbar-bg': '#eef0f3',
    'surface-bg': '#ffffff',
    'surface-alt-bg': '#f6f7f9',
    'surface-elevated-bg': '#ffffff',
    'code-bg': '#f3f4f6',
    'input-bg': '#ffffff',
    'input-border': '#7d848e',
    'button-bg': '#f6f7f9',
    'button-hover-bg': '#e4e7eb',
    'button-border': '#7d848e',
    'selection-bg': '#f5dfa8',
    'scrollbar-thumb': '#c2c8d1',
    'scrollbar-thumb-hover': '#9ea6b3',
    text: '#1d1f23',
    'text-muted': '#5c626b',
    link: '#8a5900',
    accent: '#9a6400',
    'accent-hover': '#7d5100',
    'on-accent': '#ffffff',
    'focus-ring': '#9a6400',
    border: '#d9dde3',
    danger: '#b3261e',
    warning: '#8a4f00',
    success: '#1e7b4a',
    'terminal-bg': '#f6f7f9',
    'terminal-fg': '#23262b',
    'terminal-accent': '#1a6e42',
    'terminal-cursor': '#23262b',
    'terminal-selection': '#d7dce3',
    'window-bg': '#ffffff',
    'overlay-bg': 'rgb(0 0 0 / 30%)',
    shadow: 'rgb(0 0 0 / 20%)',
    'mark-bg': '#fbe3a1',
    'warning-bg': '#fdf1d6',
    'chart-download': '#0b5cc5',
    'chart-upload': '#a35a00',
    'chart-latency': '#1e7b4a',
    'syntax-keyword': '#a0420f',
    'syntax-string': '#2e6b1f',
    'syntax-number': '#7a3e9d',
    'syntax-comment': '#5c626b',
    'syntax-function': '#0b5cad',
    'syntax-definition': '#7d5100',
    'syntax-type': '#0e6b66',
    'syntax-property': '#3d4a5c',
    'syntax-tag': '#a3262a',
    'syntax-heading': '#7d5100',
  },
  solid: {},
  highContrast: lightHighContrast,
};

const kenteNight: ThemeDefinition = {
  id: 'kente-night',
  titleKey: 'settings:themes.kenteNight',
  colorScheme: 'dark',
  glass: false,
  tokens: {
    'chrome-bg': '#140f08',
    'chrome-hover-bg': '#241c11',
    'chrome-active-bg': '#322718',
    'chrome-border': '#3a2e1e',
    'tab-bg': '#140f08',
    'tab-hover-bg': '#221a10',
    'tab-active-bg': '#2a2116',
    'tab-active-indicator': '#e8a317',
    'tab-text': '#b9ae9c',
    'tab-active-text': '#f3ebdd',
    'tab-badge-bg': '#382c1d',
    'tab-badge-text': '#eadfcb',
    'menu-bg': '#241c12',
    'statusbar-bg': '#140f08',
    'surface-bg': '#1e1810',
    'surface-alt-bg': '#241c12',
    'surface-elevated-bg': '#2a2116',
    'code-bg': '#150f08',
    'input-bg': '#150f08',
    'input-border': '#7f6f57',
    'button-bg': '#2a2116',
    'button-hover-bg': '#3a2e1e',
    'button-border': '#6f5f47',
    'selection-bg': '#4d3b12',
    'scrollbar-thumb': '#4b3c27',
    'scrollbar-thumb-hover': '#665236',
    text: '#f3ebdd',
    'text-muted': '#b9ae9c',
    link: '#f0b53a',
    accent: '#e8a317',
    'accent-hover': '#f2b32e',
    'on-accent': '#1a1a1a',
    'focus-ring': '#e8a317',
    border: '#3a2e1e',
    danger: '#ff8a7a',
    warning: '#f0b53a',
    success: '#8fd49b',
    'terminal-bg': '#110c06',
    'terminal-fg': '#eadfcb',
    'terminal-accent': '#e8a317',
    'terminal-cursor': '#eadfcb',
    'terminal-selection': '#3d3020',
    'window-bg': '#1b150d',
    'overlay-bg': 'rgb(12 8 3 / 55%)',
    shadow: 'rgb(0 0 0 / 55%)',
    'mark-bg': '#5c4510',
    'warning-bg': '#3d2f14',
    'chart-download': '#e8a317',
    'chart-upload': '#4fb57d',
    'chart-latency': '#e5735f',
    'syntax-keyword': '#f0a35e',
    'syntax-string': '#a9d48f',
    'syntax-number': '#e0a8d0',
    'syntax-comment': '#a39784',
    'syntax-function': '#8cc4e8',
    'syntax-definition': '#f3d27a',
    'syntax-type': '#6fd1b4',
    'syntax-property': '#d4c7b0',
    'syntax-tag': '#f09080',
    'syntax-heading': '#f0c15a',
  },
  solid: {},
  highContrast: darkHighContrast,
};

const duskGlass: ThemeDefinition = {
  id: 'dusk-glass',
  titleKey: 'settings:themes.duskGlass',
  colorScheme: 'dark',
  glass: true,
  tokens: {
    'chrome-bg': 'rgb(30 26 56 / 45%)',
    'chrome-hover-bg': 'rgb(255 255 255 / 8%)',
    'chrome-active-bg': 'rgb(255 255 255 / 14%)',
    'chrome-border': 'rgb(255 255 255 / 12%)',
    'tab-bg': 'transparent',
    'tab-hover-bg': 'rgb(255 255 255 / 9%)',
    'tab-active-bg': 'rgb(255 255 255 / 14%)',
    'tab-active-indicator': '#f5b841',
    'tab-text': '#c2bcd6',
    'tab-active-text': '#f3f1fa',
    'tab-badge-bg': 'rgb(255 255 255 / 12%)',
    'tab-badge-text': '#e4e0f4',
    'menu-bg': 'rgb(40 34 70 / 72%)',
    'statusbar-bg': 'rgb(30 26 56 / 45%)',
    'surface-bg': '#15122b',
    'surface-alt-bg': '#221d40',
    'surface-elevated-bg': '#2a2550',
    'code-bg': '#1f1c36',
    'input-bg': '#100e22',
    'input-border': '#8a84a8',
    'button-bg': '#2a2550',
    'button-hover-bg': '#362f63',
    'button-border': '#77719c',
    'selection-bg': '#4a3d7a',
    'scrollbar-thumb': 'rgb(255 255 255 / 22%)',
    'scrollbar-thumb-hover': 'rgb(255 255 255 / 38%)',
    text: '#f3f1fa',
    'text-muted': '#c2bcd6',
    link: '#f5b841',
    accent: '#f5b841',
    'accent-hover': '#f8c65c',
    'on-accent': '#1a1a1a',
    'focus-ring': '#f5b841',
    border: '#3a3556',
    danger: '#ff8a8a',
    warning: '#f5b841',
    success: '#7fd8a0',
    'terminal-bg': '#0c0b18',
    'terminal-fg': '#e6e2f2',
    'terminal-accent': '#f5b841',
    'terminal-cursor': '#e6e2f2',
    'terminal-selection': '#3a3266',
    'window-bg': 'transparent',
    'overlay-bg': 'rgb(8 6 20 / 50%)',
    shadow: 'rgb(0 0 0 / 50%)',
    'mark-bg': '#5e4a1a',
    'warning-bg': '#3a2f22',
    'chart-download': '#f5b841',
    'chart-upload': '#4fc3d1',
    'chart-latency': '#d08cf0',
    'syntax-keyword': '#f5b06b',
    'syntax-string': '#a3dba0',
    'syntax-number': '#e0a8f0',
    'syntax-comment': '#a49ebd',
    'syntax-function': '#8ec5f5',
    'syntax-definition': '#f5d58a',
    'syntax-type': '#6fd6cc',
    'syntax-property': '#cfc8e6',
    'syntax-tag': '#f59a9a',
    'syntax-heading': '#f5c45a',
  },
  solid: {
    'chrome-bg': '#1e1a38',
    'chrome-hover-bg': '#2b264a',
    'chrome-active-bg': '#363059',
    'chrome-border': '#3a3556',
    'tab-bg': '#1e1a38',
    'tab-hover-bg': '#282346',
    'tab-active-bg': '#34304e',
    'tab-badge-bg': '#363059',
    'menu-bg': '#282246',
    'statusbar-bg': '#1e1a38',
    'scrollbar-thumb': '#4a446e',
    'scrollbar-thumb-hover': '#625b8a',
    'window-bg': '#1b1530',
  },
  highContrast: darkHighContrast,
};

const frostGlass: ThemeDefinition = {
  id: 'frost-glass',
  titleKey: 'settings:themes.frostGlass',
  colorScheme: 'light',
  glass: true,
  tokens: {
    'chrome-bg': 'rgb(255 255 255 / 50%)',
    'chrome-hover-bg': 'rgb(20 30 50 / 7%)',
    'chrome-active-bg': 'rgb(20 30 50 / 12%)',
    'chrome-border': 'rgb(20 30 50 / 12%)',
    'tab-bg': 'transparent',
    'tab-hover-bg': 'rgb(255 255 255 / 55%)',
    'tab-active-bg': 'rgb(255 255 255 / 85%)',
    'tab-active-indicator': '#16643c',
    'tab-text': '#555b66',
    'tab-active-text': '#1c1d21',
    'tab-badge-bg': 'rgb(20 30 50 / 10%)',
    'tab-badge-text': '#3d434d',
    'menu-bg': 'rgb(255 255 255 / 78%)',
    'statusbar-bg': 'rgb(255 255 255 / 50%)',
    'surface-bg': '#fcfcfd',
    'surface-alt-bg': '#f3f5f9',
    'surface-elevated-bg': '#ffffff',
    'code-bg': '#eff1f4',
    'input-bg': '#ffffff',
    'input-border': '#7d8594',
    'button-bg': '#f3f5f9',
    'button-hover-bg': '#e3e7ee',
    'button-border': '#7d8594',
    'selection-bg': '#cfe5d8',
    'scrollbar-thumb': 'rgb(20 30 50 / 24%)',
    'scrollbar-thumb-hover': 'rgb(20 30 50 / 40%)',
    text: '#1c1d21',
    'text-muted': '#555b66',
    link: '#16643c',
    accent: '#16643c',
    'accent-hover': '#115030',
    'on-accent': '#ffffff',
    'focus-ring': '#16643c',
    border: '#dadde3',
    danger: '#b3261e',
    warning: '#8a4f00',
    success: '#16643c',
    'terminal-bg': '#f9fafc',
    'terminal-fg': '#22252b',
    'terminal-accent': '#16643c',
    'terminal-cursor': '#22252b',
    'terminal-selection': '#d2dce8',
    'window-bg': 'transparent',
    'overlay-bg': 'rgb(20 30 50 / 25%)',
    shadow: 'rgb(20 30 50 / 20%)',
    'mark-bg': '#fbe3a1',
    'warning-bg': '#fdf1d6',
    'chart-download': '#16643c',
    'chart-upload': '#b4540a',
    'chart-latency': '#3a56c5',
    'syntax-keyword': '#a0420f',
    'syntax-string': '#2e6b1f',
    'syntax-number': '#7a3e9d',
    'syntax-comment': '#555b66',
    'syntax-function': '#0b5cad',
    'syntax-definition': '#7d5100',
    'syntax-type': '#0e6b66',
    'syntax-property': '#3d4a5c',
    'syntax-tag': '#a3262a',
    'syntax-heading': '#16643c',
  },
  solid: {
    'chrome-bg': '#f5f7fa',
    'chrome-hover-bg': '#e7ebf0',
    'chrome-active-bg': '#dce1e8',
    'chrome-border': '#dadde3',
    'tab-bg': '#f5f7fa',
    'tab-hover-bg': '#eef1f6',
    'tab-active-bg': '#ffffff',
    'tab-badge-bg': '#dfe4ec',
    'menu-bg': '#ffffff',
    'statusbar-bg': '#f5f7fa',
    'scrollbar-thumb': '#b6beca',
    'scrollbar-thumb-hover': '#949eae',
    'window-bg': '#eef1f6',
  },
  highContrast: lightHighContrast,
};

const emeraldGlass: ThemeDefinition = {
  id: 'emerald-glass',
  titleKey: 'settings:themes.emeraldGlass',
  colorScheme: 'dark',
  glass: true,
  tokens: {
    'chrome-bg': 'rgb(10 46 34 / 45%)',
    'chrome-hover-bg': 'rgb(255 255 255 / 8%)',
    'chrome-active-bg': 'rgb(255 255 255 / 14%)',
    'chrome-border': 'rgb(255 255 255 / 12%)',
    'tab-bg': 'transparent',
    'tab-hover-bg': 'rgb(255 255 255 / 9%)',
    'tab-active-bg': 'rgb(255 255 255 / 14%)',
    'tab-active-indicator': '#f2c14e',
    'tab-text': '#a9c9b8',
    'tab-active-text': '#eaf6ef',
    'tab-badge-bg': 'rgb(255 255 255 / 12%)',
    'tab-badge-text': '#d4ebde',
    'menu-bg': 'rgb(14 52 38 / 75%)',
    'statusbar-bg': 'rgb(10 46 34 / 45%)',
    'surface-bg': '#071c15',
    'surface-alt-bg': '#0e2a20',
    'surface-elevated-bg': '#12382a',
    'code-bg': '#132720',
    'input-bg': '#05150f',
    'input-border': '#6f9a86',
    'button-bg': '#12382a',
    'button-hover-bg': '#1a4836',
    'button-border': '#5e8a76',
    'selection-bg': '#224b33',
    'scrollbar-thumb': 'rgb(255 255 255 / 22%)',
    'scrollbar-thumb-hover': 'rgb(255 255 255 / 38%)',
    text: '#eaf6ef',
    'text-muted': '#a9c9b8',
    link: '#f2c14e',
    accent: '#f2c14e',
    'accent-hover': '#f6ce68',
    'on-accent': '#1a1a1a',
    'focus-ring': '#f2c14e',
    border: '#2a4a3d',
    danger: '#ff8f85',
    warning: '#f2c14e',
    success: '#7fe0a6',
    'terminal-bg': '#04120d',
    'terminal-fg': '#dcefe4',
    'terminal-accent': '#f2c14e',
    'terminal-cursor': '#dcefe4',
    'terminal-selection': '#234a38',
    'window-bg': 'transparent',
    'overlay-bg': 'rgb(2 12 8 / 55%)',
    shadow: 'rgb(0 0 0 / 55%)',
    'mark-bg': '#5a4a14',
    'warning-bg': '#33301a',
    'chart-download': '#f2c14e',
    'chart-upload': '#4fc3d1',
    'chart-latency': '#7fe0a6',
    'syntax-keyword': '#f2b06b',
    'syntax-string': '#9fe0a6',
    'syntax-number': '#d9b0f0',
    'syntax-comment': '#93b5a3',
    'syntax-function': '#8ec8f0',
    'syntax-definition': '#f2d58a',
    'syntax-type': '#6fd8c4',
    'syntax-property': '#c4dccf',
    'syntax-tag': '#f59a90',
    'syntax-heading': '#f2c14e',
  },
  solid: {
    'chrome-bg': '#0a2e22',
    'chrome-hover-bg': '#143d2e',
    'chrome-active-bg': '#1c4f3c',
    'chrome-border': '#2a4a3d',
    'tab-bg': '#0a2e22',
    'tab-hover-bg': '#143d2e',
    'tab-active-bg': '#2d4d42',
    'tab-badge-bg': '#1d523e',
    'menu-bg': '#0e3426',
    'statusbar-bg': '#0a2e22',
    'scrollbar-thumb': '#336652',
    'scrollbar-thumb-hover': '#48826b',
    'window-bg': '#071f17',
  },
  highContrast: darkHighContrast,
};

/** Every theme, in the order the picker shows them. */
export const THEMES: readonly ThemeDefinition[] = [
  classicDark,
  classicLight,
  kenteNight,
  duskGlass,
  frostGlass,
  emeraldGlass,
];

const byId = new Map<string, ThemeDefinition>(THEMES.map((theme) => [theme.id, theme]));

/** The theme with this id, or the default theme for an unknown id. */
export function getTheme(id: string): ThemeDefinition {
  return byId.get(id) ?? (byId.get(DEFAULT_THEME_ID) as ThemeDefinition);
}

/** True for one of THEME_IDS. */
export function isThemeId(value: unknown): value is ThemeId {
  return typeof value === 'string' && (THEME_IDS as readonly string[]).includes(value);
}

export interface ResolveOptions {
  /** The window shows a native material, so a glass theme stays translucent. */
  readonly glass: boolean;
  readonly highContrast: boolean;
  /**
   * The user's transparency in percent, or null (the default) for the
   * theme's own look. Only pass a number when the window shows a material.
   */
  readonly transparency?: number | null;
  /**
   * How see-through tab content is, in percent, or null (the default) for
   * half of `transparency`. Only pass a number when the window shows a material.
   */
  readonly surfaceTransparency?: number | null;
}

/** Chrome backgrounds: the title bar, activity bar, sidebars, tab strip and status bar. */
const CHROME_BACKGROUNDS = ['chrome-bg', 'statusbar-bg'] as const satisfies readonly TokenName[];

/**
 * Editor and page backgrounds. By default they take half the transparency, so
 * text on them stays readable over a busy desktop. The content transparency
 * setting overrides that. The terminal background stays opaque here, because
 * xterm.js needs a solid color: its hosts paint it with --kd-surface-opacity.
 */
const SURFACE_BACKGROUNDS = [
  'surface-bg',
  'surface-alt-bg',
  'code-bg',
] as const satisfies readonly TokenName[];

/** The final token values for a theme in a window's situation. */
export function resolveTokens(theme: ThemeDefinition, options: ResolveOptions): ThemeTokens {
  const glassOn = theme.glass && options.glass && !options.highContrast;
  const tokens: Record<TokenName, string> = {
    ...theme.tokens,
    ...(glassOn ? {} : theme.solid),
    ...(options.highContrast ? theme.highContrast : {}),
  };
  if (options.highContrast) return tokens;
  const transparency = options.transparency ?? null;
  if (transparency !== null) {
    const amount = clampPercent(transparency) / 100;
    for (const name of CHROME_BACKGROUNDS) tokens[name] = withAlpha(tokens[name], 1 - amount);
    // These sit under the chrome; painting them too would stack the layers.
    tokens['window-bg'] = 'transparent';
    tokens['tab-bg'] = 'transparent';
  }
  const surface = surfaceTransparency(options);
  if (surface !== null) {
    for (const name of SURFACE_BACKGROUNDS)
      tokens[name] = withAlpha(tokens[name], 1 - surface / 100);
    // Tab content sits on the window background, so it must let the material through.
    tokens['window-bg'] = 'transparent';
  }
  return tokens;
}

/**
 * How see-through tab content is, in percent, or null when it keeps the
 * theme's own background: the content transparency if set, otherwise half
 * the background transparency. Null in high contrast.
 */
export function surfaceTransparency(options: ResolveOptions): number | null {
  if (options.highContrast) return null;
  const surface = options.surfaceTransparency ?? null;
  if (surface !== null) return clampPercent(surface);
  const transparency = options.transparency ?? null;
  return transparency === null ? null : clampPercent(transparency) / 2;
}

function clampPercent(value: number): number {
  return Math.min(Math.max(value, 0), 100);
}

/**
 * The ui.theme setting. Main and the renderer register the same definition,
 * because main validates settings:set against it.
 */
export const themeSetting: SettingDefinition<ThemeId> = {
  key: SETTING_KEYS.theme,
  titleKey: 'settings:theme',
  schema: themeIdSchema,
  defaultValue: DEFAULT_THEME_ID,
};

/**
 * The ui.transparency setting. Main and the renderer register the same
 * definition. Null keeps each theme's own look.
 */
export const transparencySetting: SettingDefinition<number | null> = {
  key: SETTING_KEYS.transparency,
  titleKey: 'settings:transparency',
  schema: transparencySchema,
  defaultValue: null,
};

/**
 * The ui.surfaceTransparency setting. Main and the renderer register the same
 * definition. Null means half the background transparency.
 */
export const surfaceTransparencySetting: SettingDefinition<number | null> = {
  key: SETTING_KEYS.surfaceTransparency,
  titleKey: 'settings:surfaceTransparency',
  schema: transparencySchema,
  defaultValue: null,
};
