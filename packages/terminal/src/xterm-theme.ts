import type { ITheme } from '@xterm/xterm';

/**
 * Terminal colors from the app theme. packages/ui sets the --kd-* tokens on
 * <html> and then the attributes below, so a change to any of them means
 * new colors. This module reads the CSS tokens directly instead of importing packages/ui.
 */
const THEME_ATTRIBUTES = ['data-theme', 'data-glass', 'data-contrast', 'data-surface-transparency'];

/** True when tab content is painted translucent, so the terminal host shows through. */
export function isSurfaceTranslucent(doc: Document): boolean {
  const value = doc.documentElement.dataset['surfaceTransparency'];
  return value !== undefined && value !== 'off';
}

/** A #rrggbb color with zero alpha, so xterm.js keeps the color for blending but paints nothing. */
function clearOf(color: string): string {
  return /^#[0-9a-f]{6}$/i.test(color) ? `${color}00` : color;
}

type Ansi = Pick<
  ITheme,
  | 'black'
  | 'red'
  | 'green'
  | 'yellow'
  | 'blue'
  | 'magenta'
  | 'cyan'
  | 'white'
  | 'brightBlack'
  | 'brightRed'
  | 'brightGreen'
  | 'brightYellow'
  | 'brightBlue'
  | 'brightMagenta'
  | 'brightCyan'
  | 'brightWhite'
>;

/** For dark backgrounds: light enough to read, "black" still visible. */
const DARK_ANSI: Ansi = {
  black: '#3b3f46',
  red: '#ef6b6b',
  green: '#8fcf6f',
  yellow: '#e6c15a',
  blue: '#6aa6f0',
  magenta: '#d08be0',
  cyan: '#5cc8c8',
  white: '#c8ccd2',
  brightBlack: '#7a808b',
  brightRed: '#ff8f8f',
  brightGreen: '#a8e08c',
  brightYellow: '#f2d47a',
  brightBlue: '#8dbcf7',
  brightMagenta: '#e0a8ee',
  brightCyan: '#7fdcdc',
  brightWhite: '#f2f3f5',
};

/** For light backgrounds: dark enough to read, "white" still visible. */
const LIGHT_ANSI: Ansi = {
  black: '#24272c',
  red: '#b3261e',
  green: '#1f7a32',
  yellow: '#7d5800',
  blue: '#1f5fbf',
  magenta: '#8a3ea6',
  cyan: '#0f6f78',
  white: '#6b7078',
  brightBlack: '#5a5f68',
  brightRed: '#c9372c',
  brightGreen: '#2b8a3e',
  brightYellow: '#8f6500',
  brightBlue: '#2c6fd6',
  brightMagenta: '#9c4bb8',
  brightCyan: '#147f89',
  brightWhite: '#3e434b',
};

/** Accessible ANSI black for dark backgrounds when OS high-contrast mode is active. */
const HIGH_CONTRAST_DARK_BLACK = '#949aa6';

/**
 * The xterm theme for the page's current app theme. Empty when no theme is
 * applied. With `clearBackground`, the background has zero alpha so the
 * host element paints it; the terminal must be created with allowTransparency.
 */
export function readTerminalTheme(doc: Document, clearBackground = false): ITheme {
  const root = doc.documentElement;
  const style = doc.defaultView?.getComputedStyle(root);
  const read = (name: string): string =>
    root.style.getPropertyValue(name).trim() || (style?.getPropertyValue(name).trim() ?? '');
  const background = read('--kd-terminal-bg');
  if (!background) return {};
  const colorScheme = root.style.colorScheme || style?.colorScheme;
  const isLight = colorScheme === 'light';
  const highContrast = root.dataset['contrast'] === 'high';
  const ansiBase = isLight ? LIGHT_ANSI : DARK_ANSI;
  const accent = read('--kd-terminal-accent');
  const foreground = read('--kd-terminal-fg');
  const selection = read('--kd-terminal-selection');
  return {
    ...ansiBase,
    ...(!isLight && highContrast ? { black: HIGH_CONTRAST_DARK_BLACK } : {}),
    ...(accent ? { green: accent } : {}),
    background: clearBackground && isSurfaceTranslucent(doc) ? clearOf(background) : background,
    foreground,
    cursor: read('--kd-terminal-cursor'),
    cursorAccent: background,
    selectionBackground: selection,
    selectionForeground: foreground,
    selectionInactiveBackground: selection,
  };
}

/** Calls `listener` after each app theme change. Returns the function that stops watching. */
export function onThemeChange(doc: Document, listener: () => void): () => void {
  const View = doc.defaultView?.MutationObserver;
  if (!View) return () => undefined;
  const observer = new View(() => listener());
  observer.observe(doc.documentElement, { attributeFilter: THEME_ATTRIBUTES });
  return () => observer.disconnect();
}
