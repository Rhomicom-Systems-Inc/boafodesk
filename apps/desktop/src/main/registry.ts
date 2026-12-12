import type {
  MainModule,
  MainRegistry,
  MainServices,
  Migration,
  SettingDefinition,
} from '@boafodesk/contracts';
import type { IpcRouter } from './ipc';

/** Collects what each package contributes on the main side. */
export class MainRegistryImpl implements MainRegistry {
  readonly settings = new Map<string, SettingDefinition>();
  readonly migrations = new Map<string, readonly Migration[]>();
  private readonly readyListeners: Array<() => void | Promise<void>> = [];
  private readonly shutdownListeners: Array<() => void | Promise<void>> = [];
  private readonly services = new Map<keyof MainServices, unknown>();

  constructor(private readonly router: IpcRouter) {}

  handle: MainRegistry['handle'] = (channel, handler) => this.router.handle(channel, handler);

  send: MainRegistry['send'] = (windowId, channel, payload) =>
    this.router.send(windowId, channel, payload);

  sendPort: MainRegistry['sendPort'] = (windowId, channel, payload, port) =>
    this.router.sendPort(windowId, channel, payload, port);

  registerSetting<T>(setting: SettingDefinition<T>): void {
    if (this.settings.has(setting.key)) throw new Error(`Duplicate setting: ${setting.key}`);
    this.settings.set(setting.key, setting as SettingDefinition);
  }

  registerMigrations(owner: string, migrations: readonly Migration[]): void {
    if (this.migrations.has(owner)) throw new Error(`Duplicate migration owner: ${owner}`);
    this.migrations.set(owner, migrations);
  }

  onReady(listener: () => void | Promise<void>): void {
    this.readyListeners.push(listener);
  }

  onShutdown(listener: () => void | Promise<void>): void {
    this.shutdownListeners.push(listener);
  }

  provide<K extends keyof MainServices>(name: K, service: MainServices[K]): void {
    if (this.services.has(name)) throw new Error(`Duplicate service: ${name}`);
    this.services.set(name, service);
  }

  service<K extends keyof MainServices>(name: K): MainServices[K] {
    if (!this.services.has(name)) throw new Error(`No module provides the service: ${name}`);
    return this.services.get(name) as MainServices[K];
  }

  async registerAll(modules: readonly MainModule[]): Promise<void> {
    for (const mod of modules) {
      await mod.register(this);
    }
  }

  /** Runs the onReady listeners in order. A failing listener is logged and does not stop the others. */
  async ready(): Promise<void> {
    for (const listener of this.readyListeners.splice(0)) {
      try {
        await listener();
      } catch (error) {
        console.error('Ready listener failed:', error);
      }
    }
  }

  async shutdown(): Promise<void> {
    const results = await Promise.allSettled(this.shutdownListeners.map((l) => l()));
    for (const r of results) {
      if (r.status === 'rejected') console.error('Shutdown listener failed:', r.reason);
    }
  }
}
