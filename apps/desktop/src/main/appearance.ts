import { release } from 'node:os';
import { nativeTheme, type BrowserWindow } from 'electron';
import {
  DEFAULT_THEME_ID,
  SETTING_KEYS,
  themeIdSchema,
  transparencySchema,
  type AppearanceState,
  type MainRegistry,
  type SettingsStore,
  type ThemeId,
} from '@boafodesk/contracts';
import {
  getTheme,
  resolveTokens,
  surfaceTransparencySetting,
  themeSetting,
  transparencySetting,
  type ThemeDefinition,
} from '@boafodesk/ui/themes';

/**
 * Window appearance: the ui.theme, ui.transparency and ui.surfaceTransparency
 * settings, the native material behind glass themes and user transparency, and the state each
 * renderer needs to paint the theme.
 *
 * Materials are set at runtime on existing windows, so a theme change never
 * needs a new window. `transparent: true` is not used: it can only be set at
 * creation and needs a frameless window on Windows.
 */

/** Windows 11 22H2, the first build where backgroundMaterial works. */
export const MIN_MATERIAL_BUILD = 22621;

/** Clear, so the material shows through the page where it paints nothing. */
const CLEAR = '#00000000';

export type NativeMaterial =
  | { readonly kind: 'vibrancy'; readonly type: 'under-window' }
  | { readonly kind: 'background-material'; readonly type: 'mica' }
  | null;

/** The Windows build number from os.release() ("10.0.22631"), or null. */
export function windowsBuild(osRelease: string): number | null {
  const build = Number(osRelease.split('.')[2]);
  return Number.isInteger(build) && build > 0 ? build : null;
}

/** The material this OS offers for glass themes, or null for a solid window. */
export function nativeMaterial(platform: NodeJS.Platform, osRelease: string): NativeMaterial {
  if (platform === 'darwin') return { kind: 'vibrancy', type: 'under-window' };
  if (platform === 'win32') {
    const build = windowsBuild(osRelease);
    return build !== null && build >= MIN_MATERIAL_BUILD
      ? { kind: 'background-material', type: 'mica' }
      : null;
  }
  return null;
}

/** Title bar control overlay colors for integrated Windows titlebars. */
export interface TitleBarOverlayOptions {
  readonly color: string;
  readonly symbolColor: string;
  readonly height: number;
}

/** Computes Windows caption overlay colors so controls keep contrast across themes. */
export function titleBarOverlay(
  theme: ThemeDefinition,
  options: { readonly glass: boolean; readonly highContrast: boolean },
): TitleBarOverlayOptions {
  const tokens = resolveTokens(theme, options);
  return {
    color: options.glass ? CLEAR : tokens['chrome-bg'],
    symbolColor: tokens['text'],
    height: 32,
  };
}

/** The parts of BrowserWindow this module uses. */
export interface AppearanceWindow {
  readonly id: number;
  isDestroyed(): boolean;
  setBackgroundColor(color: string): void;
  setVibrancy(type: 'under-window' | null): void;
  setBackgroundMaterial(material: 'none' | 'mica'): void;
  setTitleBarOverlay?(options: TitleBarOverlayOptions): void;
}

/** The OS settings that switch glass off. */
export interface AppearanceSystem {
  highContrast(): boolean;
  reducedTransparency(): boolean;
  /** Called when the OS contrast or transparency settings change. */
  onUpdated(listener: () => void): void;
  /** Native menus, dialogs and the material follow the theme's light or dark scheme. */
  setColorScheme(scheme: 'light' | 'dark'): void;
}

export interface AppearanceOptions {
  readonly registry: MainRegistry;
  readonly settings: SettingsStore;
  readonly windows: {
    all(): AppearanceWindow[];
    onCreated(listener: (win: AppearanceWindow) => void): void;
  };
  readonly system: AppearanceSystem;
  readonly material: NativeMaterial;
}

export interface AppearanceController {
  /** The state for one window. */
  state(windowId: number): AppearanceState;
  /** Background for a new window, so it does not flash white before the page paints. */
  backgroundColor(): string;
  /** Title bar overlay colors for a new window from the active theme. */
  titleBarOverlay(): TitleBarOverlayOptions;
}

export function setupAppearance(options: AppearanceOptions): AppearanceController {
  const { registry, settings, windows, system, material } = options;
  registry.registerSetting(themeSetting);
  registry.registerSetting(transparencySetting);
  registry.registerSetting(surfaceTransparencySetting);
  /** Windows where setting the material threw. They stay solid. */
  const failed = new Set<number>();

  const themeId = (): ThemeId => {
    const parsed = themeIdSchema.safeParse(settings.get(SETTING_KEYS.theme));
    return parsed.success ? parsed.data : DEFAULT_THEME_ID;
  };

  const userPercent = (key: string): number | null => {
    const parsed = transparencySchema.safeParse(settings.get(key));
    return parsed.success ? parsed.data : null;
  };

  type BaseState = Omit<
    AppearanceState,
    'glass' | 'material' | 'transparency' | 'surfaceTransparency'
  > & {
    wantsGlass: boolean;
    /** The transparency to paint when the material shows, or null. */
    wantsTransparency: number | null;
    /** The content transparency to paint when the material shows, or null. */
    wantsSurfaceTransparency: number | null;
    /** The window should show the material: a glass theme or a user transparency. */
    wantsMaterial: boolean;
  };

  const baseState = (): BaseState => {
    const id = themeId();
    const highContrast = system.highContrast();
    const reducedTransparency = system.reducedTransparency();
    const canShow = material !== null && !highContrast && !reducedTransparency;
    const wantsGlass = getTheme(id).glass && canShow;
    const wantsTransparency = canShow ? userPercent(SETTING_KEYS.transparency) : null;
    const wantsSurfaceTransparency = canShow ? userPercent(SETTING_KEYS.surfaceTransparency) : null;
    return {
      themeId: id,
      highContrast,
      reducedTransparency,
      materialAvailable: material !== null,
      wantsGlass,
      wantsTransparency,
      wantsSurfaceTransparency,
      wantsMaterial:
        wantsGlass ||
        (wantsTransparency !== null && wantsTransparency > 0) ||
        (wantsSurfaceTransparency !== null && wantsSurfaceTransparency > 0),
    };
  };

  const state = (windowId: number): AppearanceState => {
    const { wantsGlass, wantsTransparency, wantsSurfaceTransparency, wantsMaterial, ...rest } =
      baseState();
    const on = wantsMaterial && !failed.has(windowId);
    return {
      ...rest,
      glass: wantsGlass && on,
      material: on,
      transparency: on ? wantsTransparency : null,
      surfaceTransparency: on ? wantsSurfaceTransparency : null,
    };
  };

  const solidColor = (id: ThemeId, highContrast: boolean): string =>
    resolveTokens(getTheme(id), { glass: false, highContrast })['window-bg'];

  const backgroundColor = (): string => {
    const { themeId: id, highContrast, wantsMaterial } = baseState();
    return wantsMaterial ? CLEAR : solidColor(id, highContrast);
  };

  const currentOverlay = (materialOn: boolean, id: ThemeId, highContrast: boolean) =>
    titleBarOverlay(getTheme(id), { glass: materialOn, highContrast });

  const overlayForWindow = (): TitleBarOverlayOptions => {
    const { themeId: id, highContrast, wantsMaterial } = baseState();
    return currentOverlay(wantsMaterial, id, highContrast);
  };

  const setMaterial = (win: AppearanceWindow, on: boolean): void => {
    if (material?.kind === 'vibrancy') win.setVibrancy(on ? material.type : null);
    else if (material?.kind === 'background-material') {
      win.setBackgroundMaterial(on ? material.type : 'none');
    }
  };

  const applyTo = (win: AppearanceWindow): void => {
    if (win.isDestroyed()) return;
    const { wantsMaterial, themeId: id, highContrast } = baseState();
    const on = wantsMaterial && !failed.has(win.id);
    try {
      setMaterial(win, on);
    } catch (error) {
      console.error('[appearance] Cannot set the window material:', error);
      failed.add(win.id);
      try {
        setMaterial(win, false);
      } catch (cleanupError) {
        console.error('[appearance] Cannot remove the window material:', cleanupError);
      }
    }
    const effective = on && !failed.has(win.id);
    win.setBackgroundColor(effective ? CLEAR : solidColor(id, highContrast));
    if (typeof win.setTitleBarOverlay === 'function') {
      try {
        win.setTitleBarOverlay(currentOverlay(effective, id, highContrast));
      } catch (error) {
        console.error('[appearance] Cannot update the titlebar overlay:', error);
      }
    }
  };

  const last = new Map<number, string>();
  const refresh = (): void => {
    system.setColorScheme(getTheme(themeId()).colorScheme);
    for (const win of windows.all()) {
      applyTo(win);
      const next = state(win.id);
      const key = JSON.stringify(next);
      if (last.get(win.id) === key) continue;
      last.set(win.id, key);
      try {
        registry.send(win.id, 'appearance:changed', next);
      } catch (error) {
        console.error('[appearance] Cannot tell window', win.id, error);
      }
    }
  };

  windows.onCreated((win) => {
    applyTo(win);
    last.set(win.id, JSON.stringify(state(win.id)));
  });
  settings.onChange(SETTING_KEYS.theme, refresh);
  settings.onChange(SETTING_KEYS.transparency, refresh);
  settings.onChange(SETTING_KEYS.surfaceTransparency, refresh);
  system.onUpdated(refresh);
  registry.handle('appearance:get', (_request, sender) => state(sender.windowId));
  system.setColorScheme(getTheme(themeId()).colorScheme);

  return { state, backgroundColor, titleBarOverlay: overlayForWindow };
}

/** setupAppearance with Electron's nativeTheme and this OS. */
export function setupNativeAppearance(
  registry: MainRegistry,
  settings: SettingsStore,
  windows: {
    all(): BrowserWindow[];
    onCreated(listener: (win: BrowserWindow) => void): void;
  },
): AppearanceController {
  return setupAppearance({
    registry,
    settings,
    windows,
    // For tests that check glass themes in their solid form, as on a system without glass.
    material:
      process.env['BOAFODESK_NO_GLASS'] === '1'
        ? null
        : nativeMaterial(process.platform, release()),
    system: {
      highContrast: () => nativeTheme.shouldUseHighContrastColors,
      reducedTransparency: () => nativeTheme.prefersReducedTransparency,
      onUpdated: (listener) => nativeTheme.on('updated', listener),
      setColorScheme: (scheme) => {
        if (nativeTheme.themeSource !== scheme) nativeTheme.themeSource = scheme;
      },
    },
  });
}
