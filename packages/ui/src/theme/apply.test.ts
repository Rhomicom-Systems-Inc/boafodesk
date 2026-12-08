// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AppearanceState, BoafodeskApi } from '@boafodesk/contracts';
import {
  applyTheme,
  getAppliedTheme,
  onAppliedThemeChange,
  readToken,
  resetAppliedTheme,
} from './apply';
import {
  connectAppearance,
  getAppearanceState,
  onAppearanceStateChange,
  resetAppearanceState,
} from './appearance-client';
import { getTheme, resolveTokens } from './themes';
import { TOKEN_NAMES, tokenVar } from './tokens';

const root = (): HTMLElement => document.documentElement;

afterEach(() => {
  resetAppliedTheme();
  resetAppearanceState();
  root().removeAttribute('style');
  for (const name of ['theme', 'glass', 'contrast']) delete root().dataset[name];
});

describe('applyTheme', () => {
  it('sets every token, the color scheme and the attributes', () => {
    const applied = applyTheme({ themeId: 'classic-light', glass: false, highContrast: false });
    const tokens = resolveTokens(getTheme('classic-light'), { glass: false, highContrast: false });
    for (const name of TOKEN_NAMES) {
      expect(root().style.getPropertyValue(tokenVar(name))).toBe(tokens[name]);
    }
    expect(root().style.colorScheme).toBe('light');
    expect(root().dataset).toMatchObject({
      theme: 'classic-light',
      glass: 'off',
      contrast: 'normal',
    });
    expect(applied).toEqual({
      themeId: 'classic-light',
      colorScheme: 'light',
      glass: false,
      highContrast: false,
    });
  });

  it('paints a glass theme translucent only when the window has a material', () => {
    applyTheme({ themeId: 'dusk-glass', glass: true, highContrast: false });
    expect(root().dataset['glass']).toBe('on');
    expect(readToken('window-bg')).toBe('transparent');

    applyTheme({ themeId: 'dusk-glass', glass: false, highContrast: false });
    expect(root().dataset['glass']).toBe('off');
    expect(readToken('chrome-bg')).toBe(getTheme('dusk-glass').solid['chrome-bg']);
  });

  it('never paints glass for a solid theme or under high contrast', () => {
    expect(applyTheme({ themeId: 'kente-night', glass: true, highContrast: false }).glass).toBe(
      false,
    );
    const contrast = applyTheme({ themeId: 'frost-glass', glass: true, highContrast: true });
    expect(contrast.glass).toBe(false);
    expect(root().dataset['contrast']).toBe('high');
    expect(readToken('text')).toBe(getTheme('frost-glass').highContrast.text);
  });

  it('tells listeners about changes only', () => {
    const listener = vi.fn();
    const off = onAppliedThemeChange(listener);
    applyTheme({ themeId: 'classic-dark', glass: false, highContrast: false });
    applyTheme({ themeId: 'classic-dark', glass: false, highContrast: false });
    applyTheme({ themeId: 'kente-night', glass: false, highContrast: false });
    expect(listener.mock.calls.map(([theme]) => theme.themeId)).toEqual([
      'classic-dark',
      'kente-night',
    ]);
    off();
    applyTheme({ themeId: 'classic-light', glass: false, highContrast: false });
    expect(listener).toHaveBeenCalledTimes(2);
    expect(getAppliedTheme()?.themeId).toBe('classic-light');
  });

  it('keeps notifying when one listener throws', () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const after = vi.fn();
    onAppliedThemeChange(() => {
      throw new Error('boom');
    });
    onAppliedThemeChange(after);
    applyTheme({ themeId: 'classic-dark', glass: false, highContrast: false });
    expect(after).toHaveBeenCalledOnce();
  });

  it('reads nothing before a theme is applied', () => {
    expect(getAppliedTheme()).toBeNull();
    expect(readToken('text')).toBe('');
  });
});

function state(overrides: Partial<AppearanceState> = {}): AppearanceState {
  return {
    themeId: 'classic-dark',
    glass: false,
    highContrast: false,
    reducedTransparency: false,
    reopenNeeded: false,
    ...overrides,
  };
}

function fakeApi(get: () => Promise<AppearanceState>) {
  let listener: ((payload: AppearanceState) => void) | null = null;
  const api = {
    invoke: vi.fn(() => get()),
    on: vi.fn((_channel: string, next: (payload: AppearanceState) => void) => {
      listener = next;
      return () => (listener = null);
    }),
  } as unknown as Pick<BoafodeskApi, 'invoke' | 'on'>;
  return { api, emit: (payload: AppearanceState) => listener?.(payload) };
}

describe('connectAppearance', () => {
  it('paints the first state and follows changes from main', async () => {
    const { api, emit } = fakeApi(async () => state({ themeId: 'kente-night' }));
    const seen = vi.fn();
    onAppearanceStateChange(seen);
    const connection = connectAppearance(api);
    await connection.ready;
    expect(root().dataset['theme']).toBe('kente-night');
    expect(getAppearanceState()?.themeId).toBe('kente-night');

    emit(state({ themeId: 'frost-glass', glass: true }));
    expect(root().dataset).toMatchObject({ theme: 'frost-glass', glass: 'on' });
    expect(seen).toHaveBeenCalledTimes(2);

    connection.dispose();
    emit(state({ themeId: 'classic-light' }));
    expect(root().dataset['theme']).toBe('frost-glass');
  });

  it('keeps a change that arrives before the first answer', async () => {
    let answer: (value: AppearanceState) => void = () => undefined;
    const { api, emit } = fakeApi(() => new Promise((resolve) => (answer = resolve)));
    const connection = connectAppearance(api);
    emit(state({ themeId: 'emerald-glass' }));
    answer(state({ themeId: 'classic-dark' }));
    await connection.ready;
    expect(root().dataset['theme']).toBe('emerald-glass');
  });

  it('paints the default theme when main cannot answer', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { api } = fakeApi(() => Promise.reject(new Error('no handler')));
    await connectAppearance(api).ready;
    expect(root().dataset['theme']).toBe('classic-dark');
    expect(getAppearanceState()).toBeNull();
  });
});
