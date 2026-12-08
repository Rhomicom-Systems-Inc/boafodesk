/**
 * Design token names (M4.6). Each is a CSS custom property, `--kd-<name>`,
 * set on the root element by the active theme. Every package's styles use
 * these instead of fixed colors, so one theme switch restyles the window.
 *
 * Chrome is the translucent part of a glass theme (title bar, tab strip,
 * sidebars, menus, status bar). Surfaces (editors, terminal, dialogs) stay
 * opaque in every theme.
 */
export const TOKEN_NAMES = [
  // Chrome
  'chrome-bg',
  'chrome-hover-bg',
  'chrome-active-bg',
  'chrome-border',
  'tab-bg',
  'tab-hover-bg',
  'tab-active-bg',
  'tab-active-indicator',
  'tab-text',
  'tab-active-text',
  'tab-badge-bg',
  'tab-badge-text',
  'menu-bg',
  'statusbar-bg',
  // Surfaces
  'surface-bg',
  'surface-alt-bg',
  'surface-elevated-bg',
  'code-bg',
  'input-bg',
  'input-border',
  'button-bg',
  'button-hover-bg',
  'button-border',
  'selection-bg',
  'scrollbar-thumb',
  'scrollbar-thumb-hover',
  // Text
  'text',
  'text-muted',
  'link',
  // Accent and state
  'accent',
  'accent-hover',
  'on-accent',
  'focus-ring',
  'border',
  'danger',
  'warning',
  'success',
  // Terminal
  'terminal-bg',
  'terminal-fg',
  'terminal-accent',
  'terminal-cursor',
  'terminal-selection',
  // Added with the themes (M4.6)
  'window-bg',
  'overlay-bg',
  'shadow',
  'mark-bg',
  'warning-bg',
  'chart-download',
  'chart-upload',
  'chart-latency',
  'syntax-keyword',
  'syntax-string',
  'syntax-number',
  'syntax-comment',
  'syntax-function',
  'syntax-definition',
  'syntax-type',
  'syntax-property',
  'syntax-tag',
  'syntax-heading',
] as const;

export type TokenName = (typeof TOKEN_NAMES)[number];

/** The CSS custom property for a token, e.g. tokenVar('text') is "--kd-text". */
export function tokenVar(name: TokenName): `--kd-${TokenName}` {
  return `--kd-${name}`;
}
