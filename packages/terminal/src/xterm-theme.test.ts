// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { onThemeChange, readTerminalTheme } from './xterm-theme';

const root = document.documentElement;

afterEach(() => {
  root.removeAttribute('style');
  root.removeAttribute('data-theme');
  root.removeAttribute('data-contrast');
  root.removeAttribute('data-surface-transparency');
});

function setTokens(scheme: 'light' | 'dark', accent?: string): void {
  root.style.setProperty('--kd-terminal-bg', '#101010');
  root.style.setProperty('--kd-terminal-fg', '#eeeeee');
  root.style.setProperty('--kd-terminal-cursor', '#ffcc00');
  root.style.setProperty('--kd-terminal-selection', '#334455');
  if (accent) root.style.setProperty('--kd-terminal-accent', accent);
  root.style.colorScheme = scheme;
}

describe('readTerminalTheme', () => {
  it('returns an empty theme when no app theme is applied', () => {
    expect(readTerminalTheme(document)).toEqual({});
  });

  it('reads the terminal tokens', () => {
    setTokens('dark');
    const theme = readTerminalTheme(document);
    expect(theme.background).toBe('#101010');
    expect(theme.foreground).toBe('#eeeeee');
    expect(theme.cursor).toBe('#ffcc00');
    expect(theme.cursorAccent).toBe('#101010');
    expect(theme.selectionBackground).toBe('#334455');
    expect(theme.selectionForeground).toBe('#eeeeee');
    expect(theme.selectionInactiveBackground).toBe('#334455');
  });

  it('clears the background only when asked and content is translucent', () => {
    setTokens('dark');
    expect(readTerminalTheme(document, true).background).toBe('#101010');
    root.dataset['surfaceTransparency'] = 'off';
    expect(readTerminalTheme(document, true).background).toBe('#101010');
    root.dataset['surfaceTransparency'] = '60';
    expect(readTerminalTheme(document).background).toBe('#101010');
    const clear = readTerminalTheme(document, true);
    expect(clear.background).toBe('#10101000');
    expect(clear.cursorAccent).toBe('#101010');
  });

  it('wires --kd-terminal-accent into the palette', () => {
    setTokens('dark', '#7fd18b');
    expect(readTerminalTheme(document).green).toBe('#7fd18b');
  });

  it('uses a high-contrast ANSI black on dark themes when data-contrast=high', () => {
    setTokens('dark');
    const normal = readTerminalTheme(document);
    root.dataset['contrast'] = 'high';
    const highContrast = readTerminalTheme(document);
    expect(highContrast.black).not.toBe(normal.black);
    expect(highContrast.black).toBe('#949aa6');
  });

  it('falls back to computed colorScheme when inline root.style.colorScheme is unset', () => {
    setTokens('dark');
    root.style.removeProperty('color-scheme');
    const origGetComputedStyle = window.getComputedStyle;
    const spy = vi.spyOn(window, 'getComputedStyle').mockImplementation((elt, pseudoElt) => {
      const style = origGetComputedStyle(elt, pseudoElt);
      return new Proxy(style, {
        get(target, prop) {
          if (prop === 'colorScheme') return 'light';
          const value = Reflect.get(target, prop, target);
          return typeof value === 'function' ? value.bind(target) : value;
        },
      });
    });
    try {
      const theme = readTerminalTheme(document);
      expect(theme.red).toBe('#b3261e');
    } finally {
      spy.mockRestore();
    }
  });

  it('picks a different ANSI palette for light themes', () => {
    setTokens('dark');
    const dark = readTerminalTheme(document);
    setTokens('light');
    const light = readTerminalTheme(document);
    expect(light.red).not.toBe(dark.red);
    expect(light.brightWhite).not.toBe(dark.brightWhite);
  });
});

describe('onThemeChange', () => {
  it('calls the listener after a theme attribute changes and stops after dispose', async () => {
    const listener = vi.fn();
    const stop = onThemeChange(document, listener);
    root.setAttribute('data-theme', 'classic-light');
    await Promise.resolve();
    expect(listener).toHaveBeenCalledTimes(1);
    stop();
    root.setAttribute('data-theme', 'classic-dark');
    await Promise.resolve();
    expect(listener).toHaveBeenCalledTimes(1);
  });
});
