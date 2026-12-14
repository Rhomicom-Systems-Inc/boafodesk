import { beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  AppearanceState,
  InvokeChannel,
  InvokeHandler,
  MainRegistry,
  SettingDefinition,
  SettingsStore,
} from '@boafodesk/contracts';

vi.mock('electron', () => ({ nativeTheme: {} }));

const { MIN_MATERIAL_BUILD, nativeMaterial, setupAppearance, windowsBuild } =
  await import('./appearance');

type AnyHandler = (request: unknown, sender: { windowId: number }) => unknown;

class FakeRegistry implements MainRegistry {
  readonly handlers = new Map<InvokeChannel, AnyHandler>();
  readonly sent: Array<{ windowId: number; channel: string; payload: AppearanceState }> = [];
  readonly definitions = new Map<string, SettingDefinition>();

  handle<C extends InvokeChannel>(channel: C, handler: InvokeHandler<C>): void {
    this.handlers.set(channel, handler as unknown as AnyHandler);
  }
  send: MainRegistry['send'] = (windowId, channel, payload) => {
    this.sent.push({ windowId, channel, payload: payload as AppearanceState });
  };
  registerSetting: MainRegistry['registerSetting'] = (setting) => {
    this.definitions.set(setting.key, setting as SettingDefinition);
  };
  sendPort(): boolean {
    return false;
  }
  registerMigrations(): void {}
  provide(): void {}
  service(): never {
    throw new Error('No services in this test');
  }
  onReady(): void {}
  onShutdown(): void {}
  get(windowId: number): AppearanceState {
    const handler = this.handlers.get('appearance:get');
    if (!handler) throw new Error('appearance:get is not handled');
    return handler(undefined, { windowId }) as AppearanceState;
  }
}

class MemorySettings implements SettingsStore {
  readonly values = new Map<string, unknown>();
  private readonly listeners = new Map<string, Set<(value: unknown) => void>>();
  constructor(private readonly registry: FakeRegistry) {}
  get<T>(key: string): T {
    if (this.values.has(key)) return this.values.get(key) as T;
    const definition = this.registry.definitions.get(key);
    if (!definition) throw new Error(`Unknown setting: ${key}`);
    return definition.defaultValue as T;
  }
  set(key: string, value: unknown): void {
    this.values.set(key, value);
    for (const listener of this.listeners.get(key) ?? []) listener(value);
  }
  onChange(key: string, listener: (value: unknown) => void): () => void {
    const set = this.listeners.get(key) ?? new Set();
    set.add(listener);
    this.listeners.set(key, set);
    return () => set.delete(listener);
  }
}

class FakeWindow {
  static nextId = 1;
  readonly id = FakeWindow.nextId++;
  background = '';
  vibrancy: string | null = null;
  materialCalls: string[] = [];
  overlayCalls: Array<{ color: string; symbolColor: string; height: number }> = [];
  failMaterial = false;
  isDestroyed(): boolean {
    return false;
  }
  setBackgroundColor(color: string): void {
    this.background = color;
  }
  setVibrancy(type: 'under-window' | null): void {
    if (this.failMaterial && type !== null) throw new Error('No vibrancy here');
    this.vibrancy = type;
  }
  setBackgroundMaterial(material: 'none' | 'mica'): void {
    if (this.failMaterial && material !== 'none') throw new Error('No material here');
    this.materialCalls.push(material);
  }
  setTitleBarOverlay(options: { color: string; symbolColor: string; height: number }): void {
    this.overlayCalls.push(options);
  }
}

function setup(material = nativeMaterial('darwin', '24.6.0')) {
  const registry = new FakeRegistry();
  const settings = new MemorySettings(registry);
  const wins: FakeWindow[] = [];
  const created = new Set<(win: FakeWindow) => void>();
  const system = {
    highContrast: false,
    reducedTransparency: false,
    scheme: '',
    listeners: [] as Array<() => void>,
  };
  const controller = setupAppearance({
    registry,
    settings,
    material,
    windows: {
      all: () => wins,
      onCreated: (listener) => created.add(listener as (win: FakeWindow) => void),
    },
    system: {
      highContrast: () => system.highContrast,
      reducedTransparency: () => system.reducedTransparency,
      onUpdated: (listener) => system.listeners.push(listener),
      setColorScheme: (scheme) => (system.scheme = scheme),
    },
  });
  const open = (win = new FakeWindow()): FakeWindow => {
    wins.push(win);
    for (const listener of created) listener(win);
    return win;
  };
  const osChanged = (): void => {
    for (const listener of system.listeners) listener();
  };
  return { registry, settings, system, controller, open, osChanged };
}

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

describe('native materials', () => {
  it('reads the Windows build from os.release()', () => {
    expect(windowsBuild('10.0.22631')).toBe(22631);
    expect(windowsBuild('10.0')).toBeNull();
    expect(windowsBuild('garbage')).toBeNull();
  });

  it('uses vibrancy on macOS, Mica from Windows 11 22H2, and nothing elsewhere', () => {
    expect(nativeMaterial('darwin', '24.6.0')).toEqual({ kind: 'vibrancy', type: 'under-window' });
    expect(nativeMaterial('win32', `10.0.${MIN_MATERIAL_BUILD}`)).toEqual({
      kind: 'background-material',
      type: 'mica',
    });
    expect(nativeMaterial('win32', '10.0.22000')).toBeNull();
    expect(nativeMaterial('win32', '10.0.19045')).toBeNull();
    expect(nativeMaterial('linux', '6.8.0')).toBeNull();
  });
});

describe('setupAppearance', () => {
  it('registers ui.theme with the default theme and answers appearance:get', () => {
    const { registry, controller } = setup();
    expect(registry.definitions.get('ui.theme')?.defaultValue).toBe('classic-dark');
    expect(registry.definitions.get('ui.transparency')?.defaultValue).toBeNull();
    expect(registry.definitions.get('ui.surfaceTransparency')?.defaultValue).toBeNull();
    expect(registry.get(1)).toEqual({
      themeId: 'classic-dark',
      glass: false,
      highContrast: false,
      reducedTransparency: false,
      material: false,
      materialAvailable: true,
      transparency: null,
      surfaceTransparency: null,
    });
    expect(controller.backgroundColor()).toBe('#1e1f22');
  });

  it('removes the vibrancy a new macOS window starts with when the theme is solid', () => {
    const { open } = setup();
    const start = new FakeWindow();
    start.vibrancy = 'under-window';
    const win = open(start);
    expect(win.vibrancy).toBeNull();
    expect(win.background).toBe('#1e1f22');
  });

  it('turns the material on for a user transparency on a solid theme', () => {
    const { registry, settings, open, controller } = setup();
    const win = open();
    settings.set('ui.transparency', 30);
    expect(win.vibrancy).toBe('under-window');
    expect(win.background).toBe('#00000000');
    expect(controller.backgroundColor()).toBe('#00000000');
    expect(registry.sent.at(-1)?.payload).toMatchObject({
      glass: false,
      material: true,
      transparency: 30,
    });

    settings.set('ui.transparency', 0);
    expect(win.vibrancy).toBeNull();
    expect(win.background).toBe('#1e1f22');
    expect(registry.sent.at(-1)?.payload).toMatchObject({ material: false, transparency: null });
  });

  it('sends the content transparency and turns the material on for it alone', () => {
    const { registry, settings, system, open } = setup();
    const win = open();
    settings.set('ui.surfaceTransparency', 60);
    expect(win.vibrancy).toBe('under-window');
    expect(registry.sent.at(-1)?.payload).toMatchObject({
      material: true,
      transparency: null,
      surfaceTransparency: 60,
    });

    settings.set('ui.transparency', 40);
    expect(registry.sent.at(-1)?.payload).toMatchObject({
      transparency: 40,
      surfaceTransparency: 60,
    });

    system.highContrast = true;
    settings.set('ui.surfaceTransparency', 70);
    expect(win.vibrancy).toBeNull();
    expect(registry.sent.at(-1)?.payload).toMatchObject({
      material: false,
      transparency: null,
      surfaceTransparency: null,
    });
  });

  it('keeps the window solid for a transparency when the OS reduces transparency', () => {
    const { registry, settings, system, open, osChanged } = setup();
    const win = open();
    settings.set('ui.transparency', 50);
    system.reducedTransparency = true;
    osChanged();
    expect(win.vibrancy).toBeNull();
    expect(registry.sent.at(-1)?.payload).toMatchObject({ material: false, transparency: null });
  });

  it('reports no material and ignores a transparency where the OS has none', () => {
    const { registry, settings, open } = setup(null);
    const win = open();
    settings.set('ui.transparency', 50);
    expect(win.background).toBe('#1e1f22');
    expect(registry.get(win.id)).toMatchObject({
      materialAvailable: false,
      material: false,
      transparency: null,
    });
  });

  it('turns vibrancy on for a glass theme and tells every window', () => {
    const { registry, settings, system, open, controller } = setup();
    const [a, b] = [open(), open()];
    settings.set('ui.theme', 'dusk-glass');
    for (const win of [a, b]) {
      expect(win.vibrancy).toBe('under-window');
      expect(win.background).toBe('#00000000');
    }
    expect(registry.sent.map((m) => [m.windowId, m.channel, m.payload.glass])).toEqual([
      [a.id, 'appearance:changed', true],
      [b.id, 'appearance:changed', true],
    ]);
    expect(system.scheme).toBe('dark');
    expect(controller.backgroundColor()).toBe('#00000000');

    settings.set('ui.theme', 'classic-light');
    expect(a.vibrancy).toBeNull();
    expect(a.background).toBe('#ffffff');
    expect(system.scheme).toBe('light');
    expect(registry.sent.at(-1)?.payload).toMatchObject({ themeId: 'classic-light', glass: false });
  });

  it('switches glass off for high contrast and reduced transparency', () => {
    const { registry, settings, system, open, osChanged } = setup();
    const win = open();
    settings.set('ui.theme', 'emerald-glass');
    system.reducedTransparency = true;
    osChanged();
    expect(win.vibrancy).toBeNull();
    expect(win.background).toBe('#071f17');
    expect(registry.get(win.id)).toMatchObject({ glass: false, reducedTransparency: true });

    system.reducedTransparency = false;
    system.highContrast = true;
    osChanged();
    expect(registry.get(win.id)).toMatchObject({ glass: false, highContrast: true });
    system.highContrast = false;
    osChanged();
    expect(registry.get(win.id).glass).toBe(true);
    expect(win.vibrancy).toBe('under-window');
  });

  it('does not send a change that changes nothing', () => {
    const { registry, settings, open, osChanged } = setup();
    open();
    settings.set('ui.theme', 'kente-night');
    const count = registry.sent.length;
    osChanged();
    expect(registry.sent.length).toBe(count);
  });

  it('keeps glass themes solid where the OS has no material', () => {
    const { registry, settings, open } = setup(nativeMaterial('linux', '6.8.0'));
    const win = open();
    settings.set('ui.theme', 'frost-glass');
    expect(registry.get(win.id).glass).toBe(false);
    expect(win.background).toBe('#eef1f6');
  });

  it('uses Mica on Windows and removes it for a solid theme', () => {
    const { settings, open } = setup(nativeMaterial('win32', '10.0.22631'));
    const win = open();
    settings.set('ui.theme', 'dusk-glass');
    settings.set('ui.theme', 'classic-dark');
    expect(win.materialCalls).toEqual(['none', 'mica', 'none']);
  });

  it('falls back to the solid form when the material cannot be set', () => {
    const { registry, settings, open } = setup();
    const win = new FakeWindow();
    win.failMaterial = true;
    open(win);
    settings.set('ui.theme', 'dusk-glass');
    expect(registry.get(win.id)).toMatchObject({ glass: false });
    expect(win.background).toBe('#1b1530');
  });

  it('treats an invalid stored theme as the default', () => {
    const { registry, settings } = setup();
    settings.values.set('ui.theme', 'no-such-theme');
    expect(registry.get(1).themeId).toBe('classic-dark');
  });

  it('computes and updates title bar overlay colors across light, dark, and glass themes', () => {
    const { settings, open, controller } = setup(nativeMaterial('win32', '10.0.22631'));
    const win = open();
    expect(controller.titleBarOverlay()).toEqual({
      color: '#17181b',
      symbolColor: '#e7e8ea',
      height: 32,
    });
    settings.set('ui.theme', 'classic-light');
    expect(controller.titleBarOverlay()).toEqual({
      color: '#eef0f3',
      symbolColor: '#1d1f23',
      height: 32,
    });
    settings.set('ui.theme', 'frost-glass');
    expect(controller.titleBarOverlay()).toEqual({
      color: '#00000000',
      symbolColor: '#1c1d21',
      height: 32,
    });
    expect(win.overlayCalls.at(-1)).toEqual({
      color: '#00000000',
      symbolColor: '#1c1d21',
      height: 32,
    });
  });
});
