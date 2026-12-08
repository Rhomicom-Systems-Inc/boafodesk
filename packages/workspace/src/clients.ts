import type {
  BoafodeskApi,
  ProjectAccess,
  SettingDefinition,
  SettingsAccess,
} from '@boafodesk/contracts';

type Listener<T> = (value: T) => void;

/**
 * Settings as a renderer sees them. Main holds the values and validates
 * every change; settings registered only in the renderer give the default
 * until main knows a value for them.
 */
export class SettingsClient implements SettingsAccess {
  private values = new Map<string, unknown>();
  private readonly listeners = new Map<string, Set<Listener<unknown>>>();

  constructor(
    private readonly api: BoafodeskApi,
    private readonly definitions: ReadonlyMap<string, SettingDefinition>,
  ) {}

  /** Subscribes to changes from main and loads the current values. Returns the unsubscribe function. */
  connect(onError: (error: unknown) => void): () => void {
    const off = this.api.on('settings:changed', ({ key, value }) => this.apply(key, value));
    this.api
      .invoke('settings:getAll')
      .then((all) => {
        for (const [key, value] of Object.entries(all)) this.apply(key, value);
      })
      .catch(onError);
    return off;
  }

  get<T>(key: string): T {
    const definition = this.definitions.get(key);
    if (this.values.has(key)) {
      const value = this.values.get(key);
      // A value main accepted but this renderer's schema refuses falls back to the default.
      if (!definition || definition.schema.safeParse(value).success) return value as T;
    }
    if (!definition) throw new Error(`Unknown setting: ${key}`);
    return definition.defaultValue as T;
  }

  async set(key: string, value: unknown): Promise<void> {
    const definition = this.definitions.get(key);
    if (definition) definition.schema.parse(value);
    await this.api.invoke('settings:set', { key, value });
    this.apply(key, value);
  }

  onChange(key: string, listener: (value: unknown) => void): () => void {
    const set = this.listeners.get(key) ?? new Set();
    set.add(listener);
    this.listeners.set(key, set);
    return () => set.delete(listener);
  }

  private apply(key: string, value: unknown): void {
    const known = this.values.has(key);
    const before = this.values.get(key);
    this.values.set(key, value);
    if (known && Object.is(before, value)) return;
    for (const listener of [...(this.listeners.get(key) ?? [])]) listener(value);
  }
}

/** Project folders, shared by all windows. Main owns the list. */
export class ProjectsClient implements ProjectAccess {
  private folders: readonly string[] = [];
  private readonly listeners = new Set<Listener<readonly string[]>>();

  constructor(private readonly api: BoafodeskApi) {}

  connect(onError: (error: unknown) => void): () => void {
    const off = this.api.on('project:changed', ({ folders }) => this.apply(folders));
    this.api
      .invoke('project:list')
      .then((folders) => this.apply(folders))
      .catch(onError);
    return off;
  }

  list(): readonly string[] {
    return this.folders;
  }

  async add(): Promise<string | null> {
    const { path } = await this.api.invoke('project:add');
    if (path !== null && !this.folders.includes(path)) this.apply([...this.folders, path]);
    return path;
  }

  async remove(path: string): Promise<void> {
    await this.api.invoke('project:remove', { path });
    this.apply(this.folders.filter((folder) => folder !== path));
  }

  onChange(listener: (folders: readonly string[]) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private apply(folders: readonly string[]): void {
    const same =
      folders.length === this.folders.length && folders.every((f, i) => f === this.folders[i]);
    if (same) return;
    this.folders = folders;
    for (const listener of [...this.listeners]) listener(folders);
  }
}
