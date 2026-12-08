import { copyFile, readFile } from 'node:fs/promises';
import type { SettingDefinition, SettingsStore } from '@boafodesk/contracts';
import { DebouncedWriter, writeFileAtomic } from './atomic-file';

export type SettingDefinitions = ReadonlyMap<string, SettingDefinition>;

type ChangeListener = (value: unknown) => void;

export interface SettingsFileOptions {
  /** Path of settings.json. */
  readonly file: string;
  /** The settings registered in main. Read on every call, so later registrations count. */
  readonly definitions: () => SettingDefinitions;
  readonly delayMs?: number;
  readonly onError?: (error: unknown) => void;
}

/**
 * Settings registered in main, stored as one flat JSON object in
 * `settings.json` (`{ "updates.enabled": false }`). Main is the source of
 * truth: renderers read every value with settings:getAll and change them with
 * settings:set, which this store validates against the registered schema.
 *
 * Keys in the file that no module registered are kept, so a setting survives
 * a version that does not know it.
 */
export class SettingsFileStore implements SettingsStore {
  private values: Record<string, unknown> = {};
  private readonly listeners = new Map<string, Set<ChangeListener>>();
  private readonly anyListeners = new Set<(key: string, value: unknown) => void>();
  private readonly writer: DebouncedWriter;
  private readonly onError: (error: unknown) => void;
  /** False when a broken settings.json could not be backed up, so it must not be overwritten. */
  private writable = true;

  constructor(private readonly options: SettingsFileOptions) {
    this.onError =
      options.onError ?? ((error) => console.error('[workspace] Settings write failed:', error));
    this.writer = new DebouncedWriter(
      options.delayMs ?? 100,
      () => writeFileAtomic(options.file, `${JSON.stringify(this.values, null, 2)}\n`),
      this.onError,
    );
  }

  /**
   * Reads settings.json. A missing file means defaults. A broken one is
   * logged, copied to settings.json.bak so the user can recover it, and
   * ignored. If that copy fails the file is never overwritten in this run.
   */
  async load(): Promise<void> {
    let text: string;
    try {
      text = await readFile(this.options.file, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
      this.onError(error);
      await this.backUpBrokenFile();
      return;
    }
    try {
      const parsed: unknown = JSON.parse(text);
      if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('settings.json does not hold an object');
      }
      this.values = { ...(parsed as Record<string, unknown>) };
    } catch (error) {
      this.onError(error);
      await this.backUpBrokenFile();
    }
  }

  private async backUpBrokenFile(): Promise<void> {
    try {
      await copyFile(this.options.file, `${this.options.file}.bak`);
    } catch (error) {
      this.writable = false;
      this.onError(error);
    }
  }

  get<T>(key: string): T {
    const definition = this.definition(key);
    if (Object.hasOwn(this.values, key)) {
      const parsed = definition.schema.safeParse(this.values[key]);
      if (parsed.success) return parsed.data as T;
    }
    return definition.defaultValue as T;
  }

  /** Every registered setting with its current value. */
  getAll(): Record<string, unknown> {
    const all: Record<string, unknown> = {};
    for (const key of this.options.definitions().keys()) all[key] = this.get(key);
    return all;
  }

  /** Throws for an unknown key or a value its schema refuses. */
  set(key: string, value: unknown): void {
    const definition = this.definition(key);
    const parsed = definition.schema.safeParse(value);
    if (!parsed.success) throw new Error(`Invalid value for setting ${key}`);
    this.values[key] = parsed.data;
    if (this.writable) this.writer.schedule();
    for (const listener of this.listeners.get(key) ?? []) this.call(() => listener(parsed.data));
    for (const listener of this.anyListeners) this.call(() => listener(key, parsed.data));
  }

  onChange(key: string, listener: ChangeListener): () => void {
    let set = this.listeners.get(key);
    if (!set) {
      set = new Set();
      this.listeners.set(key, set);
    }
    set.add(listener);
    return () => set.delete(listener);
  }

  /** Called for every change, e.g. to tell all windows. */
  onAnyChange(listener: (key: string, value: unknown) => void): () => void {
    this.anyListeners.add(listener);
    return () => this.anyListeners.delete(listener);
  }

  flush(): Promise<void> {
    return this.writer.flush();
  }

  private definition(key: string): SettingDefinition {
    const definition = this.options.definitions().get(key);
    if (!definition) throw new Error(`Unknown setting: ${key}`);
    return definition;
  }

  private call(run: () => void): void {
    try {
      run();
    } catch (error) {
      this.onError(error);
    }
  }
}
