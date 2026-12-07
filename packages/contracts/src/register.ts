import type { z } from 'zod';
import type {
  EventChannel,
  EventPayload,
  InvokeChannel,
  InvokeRequest,
  InvokeResponse,
} from './ipc';
import type { TabKind } from './tab-kind';

/**
 * Each package registers what it contributes through its own `register()`
 * function, so no two packages edit a shared registry file. Packages expose
 * `./main` and `./renderer` entry points so main-only code never reaches a
 * renderer bundle.
 */

export interface Command {
  /** Namespaced id, e.g. "terminal.new". */
  readonly id: string;
  readonly titleKey: string;
  /** Electron accelerator syntax, e.g. "CmdOrCtrl+Shift+T". */
  readonly keybinding?: string;
  run(): void | Promise<void>;
}

export interface SettingDefinition<T = unknown> {
  /** Namespaced key, e.g. "terminal.fontSize". */
  readonly key: string;
  readonly titleKey: string;
  readonly schema: z.ZodType<T>;
  readonly defaultValue: T;
}

export type TranslationResources = Readonly<
  Record<string, string | Readonly<Record<string, string>>>
>;

export interface RendererRegistry {
  registerTabKind<State>(kind: TabKind<State>): void;
  registerCommand(command: Command): void;
  registerSetting<T>(setting: SettingDefinition<T>): void;
  /** Adds strings for `namespace` in `language` (BCP 47, e.g. "en"). */
  registerTranslations(namespace: string, language: string, resources: TranslationResources): void;
}

export interface RendererModule {
  readonly id: string;
  register(registry: RendererRegistry): void;
}

/** Who sent an IPC request. Main fills this in after checking the sender frame. */
export interface IpcSender {
  readonly windowId: number;
}

export type InvokeHandler<C extends InvokeChannel> = (
  request: InvokeRequest<C>,
  sender: IpcSender,
) => InvokeResponse<C> | Promise<InvokeResponse<C>>;

/** The minimum database surface a migration needs. Implemented by the storage package. */
export interface MigrationDb {
  exec(sql: string): void;
}

export interface Migration {
  /** Strictly increasing per owner, starting at 1. */
  readonly version: number;
  readonly name: string;
  up(db: MigrationDb): void;
}

export interface MainRegistry {
  /** Handles an invoke channel. One handler per channel; a second registration throws. */
  handle<C extends InvokeChannel>(channel: C, handler: InvokeHandler<C>): void;
  /** Sends an event to one window. Validated against its schema before sending. */
  send<C extends EventChannel>(windowId: number, channel: C, payload: EventPayload<C>): void;
  registerSetting<T>(setting: SettingDefinition<T>): void;
  /** Database migrations owned by a package, applied in version order. */
  registerMigrations(owner: string, migrations: readonly Migration[]): void;
  /** Called before the app quits. Use it to flush state and stop child processes. */
  onShutdown(listener: () => void | Promise<void>): void;
}

export interface MainModule {
  readonly id: string;
  register(registry: MainRegistry): void | Promise<void>;
}
