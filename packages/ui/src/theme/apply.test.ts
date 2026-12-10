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
  for (const name of ['theme', 'glass', 'contrast', 'transparency', 'surfaceTransparency'])
    delete root().dataset[name];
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
      transparency: 'theme',
      surfaceTransparency: 'off',
    });
    expect(root().style.getPropertyValue('--kd-surface-opacity')).toBe('100%');
    expect(applied).toEqual({
      themeId: 'classic-light',
      colorScheme: 'light',
      glass: false,
      highContrast: false,
      transparency: null,
      surfaceTransparency: null,
    });
  });

  it('paints a user transparency and tells listeners when it changes', () => {
    const listener = vi.fn();
    onAppliedThemeChange(listener);
    applyTheme({ themeId: 'classic-dark', glass: false, highContrast: false, transparency: null });
    applyTheme({ themeId: 'classic-dark', glass: false, highContrast: false, transparency: 40 });
    expect(listener).toHaveBeenCalledTimes(2);
    expect(root().dataset['transparency']).toBe('40');
    expect(readToken('chrome-bg')).toBe('rgb(23 24 27 / 60%)');
    expect(readToken('window-bg')).toBe('transparent');
    expect(root().dataset['surfaceTransparency']).toBe('20');
    expect(root().style.getPropertyValue('--kd-surface-opacity')).toBe('80%');
  });

  it('paints a content transparency and tells listeners when only it changes', () => {
    const listener = vi.fn();
    onAppliedThemeChange(listener);
    const base = { themeId: 'classic-dark', glass: false, highContrast: false } as const;
    applyTheme({ ...base, transparency: 40, surfaceTransparency: null });
    applyTheme({ ...base, transparency: 40, surfaceTransparency: 70 });
    expect(listener).toHaveBeenCalledTimes(2);
    expect(listener).toHaveBeenLastCalledWith(expect.objectContaining({ surfaceTransparency: 70 }));
    expect(root().dataset['surfaceTransparency']).toBe('70');
    expect(root().style.getPropertyValue('--kd-surface-opacity')).toBe('30%');
    expect(readToken('surface-bg')).toBe('rgb(30 31 34 / 30%)');
    expect(readToken('chrome-bg')).toBe('rgb(23 24 27 / 60%)');
  });

  it('ignores a user transparency in high contrast', () => {
    const applied = applyTheme({
      themeId: 'classic-dark',
      glass: false,
      highContrast: true,
      transparency: 40,
      surfaceTransparency: 60,
    });
    expect(applied.transparency).toBeNull();
    expect(applied.surfaceTransparency).toBeNull();
    expect(root().dataset['transparency']).toBe('theme');
    expect(root().dataset['surfaceTransparency']).toBe('off');
    expect(readToken('chrome-bg')).toBe('#17181b');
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
    material: false,
    materialAvailable: true,
    transparency: null,
    surfaceTransparency: null,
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
