// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { onThemeChange, readTerminalTheme } from './xterm-theme';

const root = document.documentElement;

afterEach(() => {
  root.removeAttribute('style');
  root.removeAttribute('data-theme');
});

function setTokens(scheme: 'light' | 'dark'): void {
  root.style.setProperty('--kd-terminal-bg', '#101010');
  root.style.setProperty('--kd-terminal-fg', '#eeeeee');
  root.style.setProperty('--kd-terminal-cursor', '#ffcc00');
  root.style.setProperty('--kd-terminal-selection', '#334455');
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
