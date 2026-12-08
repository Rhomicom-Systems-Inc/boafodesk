import { describe, expect, it } from 'vitest';
import { THEME_IDS } from '@boafodesk/contracts';
import { contrastRatio, parseColor } from './color';
import { getTheme, resolveTokens, THEMES, type ThemeTokens } from './themes';
import { TOKEN_NAMES, type TokenName } from './tokens';

type Pair = readonly [foreground: TokenName, background: TokenName];

const pairsFor = (fg: TokenName, backgrounds: readonly TokenName[]): Pair[] =>
  backgrounds.map((bg) => [fg, bg] as const);

/** Text pairs that must reach 4.5:1 (WCAG AA, normal text). */
const TEXT_PAIRS: readonly Pair[] = [
  ...pairsFor('text', [
    'surface-bg',
    'surface-alt-bg',
    'surface-elevated-bg',
    'code-bg',
    'chrome-bg',
    'chrome-hover-bg',
    'chrome-active-bg',
    'menu-bg',
    'statusbar-bg',
    'input-bg',
    'button-bg',
    'button-hover-bg',
    'tab-active-bg',
    'selection-bg',
    'mark-bg',
    'warning-bg',
    'window-bg',
  ]),
  ...pairsFor('text-muted', [
    'surface-bg',
    'surface-alt-bg',
    'surface-elevated-bg',
    'code-bg',
    'chrome-bg',
    'menu-bg',
    'statusbar-bg',
    'input-bg',
    'button-bg',
    'selection-bg',
    'window-bg',
  ]),
  ['tab-text', 'tab-bg'],
  ['tab-text', 'tab-hover-bg'],
  ['tab-text', 'chrome-bg'],
  ['tab-active-text', 'tab-active-bg'],
  ['tab-badge-text', 'tab-badge-bg'],
  ['on-accent', 'accent'],
  ['on-accent', 'accent-hover'],
  ...pairsFor('link', ['surface-bg', 'surface-alt-bg', 'code-bg']),
  ...pairsFor('danger', ['surface-bg', 'surface-alt-bg', 'chrome-bg', 'menu-bg']),
  ...pairsFor('warning', ['surface-bg', 'surface-alt-bg', 'chrome-bg', 'warning-bg']),
  ...pairsFor('success', ['surface-bg', 'surface-alt-bg', 'chrome-bg']),
  ['terminal-fg', 'terminal-bg'],
  ['terminal-fg', 'terminal-selection'],
  ['terminal-accent', 'terminal-bg'],
  ...(
    [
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
    ] as const
  ).flatMap((token) => pairsFor(token, ['code-bg', 'surface-bg', 'surface-alt-bg'])),
];

/** Non-text pairs that must reach 3:1 (WCAG 1.4.11: borders and indicators that show state). */
const UI_PAIRS: readonly Pair[] = [
  ...pairsFor('focus-ring', ['surface-bg', 'surface-alt-bg', 'chrome-bg', 'menu-bg']),
  ...pairsFor('input-border', ['input-bg', 'surface-bg', 'surface-alt-bg', 'chrome-bg']),
  ...pairsFor('accent', ['surface-bg', 'chrome-bg']),
  ['tab-active-indicator', 'tab-active-bg'],
  ['terminal-cursor', 'terminal-bg'],
  ...pairsFor('chart-download', ['surface-bg']),
  ...pairsFor('chart-upload', ['surface-bg']),
  ...pairsFor('chart-latency', ['surface-bg']),
];

/** In the solid form every background is opaque, so the window color is only a safeguard. */
function ratio(tokens: ThemeTokens, [fg, bg]: Pair): number {
  return contrastRatio(tokens[fg], tokens[bg], tokens['window-bg']);
}

const forms = THEMES.flatMap((theme) =>
  [false, true].map((highContrast) => ({
    name: `${theme.id}${highContrast ? ' (high contrast)' : ''}`,
    tokens: resolveTokens(theme, { glass: false, highContrast }),
  })),
);

describe('themes', () => {
  it('ships one definition per theme id, in order', () => {
    expect(THEMES.map((theme) => theme.id)).toEqual([...THEME_IDS]);
  });

  it.each(THEMES)('$id defines every token with a color', (theme) => {
    for (const name of TOKEN_NAMES) {
      const value = theme.tokens[name];
      expect(value, name).toBeTypeOf('string');
      expect(parseColor(value), `${name}: ${value}`).not.toBeNull();
    }
    for (const value of [...Object.values(theme.solid), ...Object.values(theme.highContrast)]) {
      expect(parseColor(value), value).not.toBeNull();
    }
  });

  it.each(THEMES.filter((theme) => theme.glass))(
    '$id has an opaque solid form for every translucent chrome token',
    (theme) => {
      const solid = resolveTokens(theme, { glass: false, highContrast: false });
      for (const name of [
        'chrome-bg',
        'chrome-hover-bg',
        'chrome-active-bg',
        'tab-bg',
        'tab-hover-bg',
        'tab-active-bg',
        'tab-badge-bg',
        'menu-bg',
        'statusbar-bg',
        'scrollbar-thumb',
        'scrollbar-thumb-hover',
        'window-bg',
      ] as const) {
        expect(parseColor(solid[name])?.a, name).toBe(1);
      }
    },
  );

  it.each(THEMES)('$id keeps surfaces opaque in every form', (theme) => {
    for (const glass of [true, false]) {
      const tokens = resolveTokens(theme, { glass, highContrast: false });
      for (const name of [
        'surface-bg',
        'surface-alt-bg',
        'surface-elevated-bg',
        'code-bg',
        'terminal-bg',
      ] as const) {
        expect(parseColor(tokens[name])?.a, name).toBe(1);
      }
    }
  });

  it.each(forms)('$name: text pairs reach 4.5:1', ({ tokens }) => {
    const failures = TEXT_PAIRS.map((pair) => ({ pair, ratio: ratio(tokens, pair) }))
      .filter(({ ratio: value }) => value < 4.5)
      .map(({ pair, ratio: value }) => `${pair[0]} on ${pair[1]}: ${value.toFixed(2)}`);
    expect(failures).toEqual([]);
  });

  it.each(forms)('$name: borders and indicators reach 3:1', ({ tokens }) => {
    const failures = UI_PAIRS.map((pair) => ({ pair, ratio: ratio(tokens, pair) }))
      .filter(({ ratio: value }) => value < 3)
      .map(({ pair, ratio: value }) => `${pair[0]} on ${pair[1]}: ${value.toFixed(2)}`);
    expect(failures).toEqual([]);
  });

  it('falls back to the default theme for an unknown id', () => {
    expect(getTheme('no-such-theme').id).toBe('classic-dark');
  });

  it('keeps glass tokens only while the window has a material', () => {
    const dusk = getTheme('dusk-glass');
    expect(resolveTokens(dusk, { glass: true, highContrast: false })['chrome-bg']).toBe(
      dusk.tokens['chrome-bg'],
    );
    expect(resolveTokens(dusk, { glass: false, highContrast: false })['chrome-bg']).toBe(
      dusk.solid['chrome-bg'],
    );
    expect(resolveTokens(dusk, { glass: true, highContrast: true })['chrome-bg']).toBe(
      dusk.solid['chrome-bg'],
    );
  });
});
