import type { z } from 'zod';
import type {
  EventChannel,
  EventPayload,
  InvokeChannel,
  InvokeRequest,
  InvokeResponse,
  PortChannel,
  PortPayload,
  RecentFile,
} from './ipc';
import type { TabKind } from './tab-kind';
import type { RemoteHostAccess, SshProfileWriter, TransferSiteWriter } from './transfer';
import type { CommandContext, FileHandler, SidebarView, WorkbenchServices } from './workbench';
import type { VncProfile } from './vnc';

/**
 * Each package registers what it contributes through its own `register()`
 * function, so no two packages edit a shared registry file. Packages expose
 * `./main` and `./renderer` entry points so main-only code never reaches a
 * renderer bundle.
 */

export interface Command {
  /** Namespaced id, e.g. "terminal.new". */
  readonly id: string;
  /** "<namespace>:<key>", e.g. "terminal:newTerminal". Translated with WorkbenchServices.translate. */
  readonly titleKey: string;
  /** Electron accelerator syntax, e.g. "CmdOrCtrl+Shift+T". */
  readonly keybinding?: string;
  /** Hides the command from the palette and ignores its keybinding when false. */
  enabled?(context: CommandContext): boolean;
  run(context: CommandContext): void | Promise<void>;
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
  registerFileHandler(handler: FileHandler): void;
  registerSidebarView(view: SidebarView): void;
}

export interface RendererModule {
  readonly id: string;
  register(registry: RendererRegistry): void;
  /**
   * Runs once the window's workbench exists, for work that needs its services
   * from the start, such as a status bar item. The returned function runs when
   * the workbench goes away.
   */
  activate?(services: WorkbenchServices): (() => void) | void;
}

/**
 * A MessagePortMain from Electron, kept opaque so this package does not
 * depend on Electron.
 */
export interface MainMessagePort {
  close(): void;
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

export type SqlValue = string | number | bigint | Uint8Array | null;

/** A prepared statement. Positional parameters bind to `?` in order. */
export interface SqlStatement {
  run(...params: SqlValue[]): { changes: number; lastInsertRowid: number | bigint };
  /** The first row, or undefined. Rows are plain objects keyed by column name. */
  get(...params: SqlValue[]): unknown;
  all(...params: SqlValue[]): unknown[];
}

/**
 * The app's SQLite database, for packages that keep their own tables
 * (created through registerMigrations). Provided by the desktop app once the
 * database is open and migrated. Calls are synchronous and run in main.
 */
export interface SqlDatabase extends MigrationDb {
  prepare(sql: string): SqlStatement;
  /** Runs `fn` in a transaction: committed if it returns, rolled back if it throws. */
  transaction<T>(fn: () => T): T;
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
  /**
   * Sends one MessagePort to one window's main frame, with a payload checked
   * against its port channel schema. Returns false, and closes the port, when
   * the window is gone or not showing our renderer.
   */
  sendPort<C extends PortChannel>(
    windowId: number,
    channel: C,
    payload: PortPayload<C>,
    port: MainMessagePort,
  ): boolean;
  registerSetting<T>(setting: SettingDefinition<T>): void;
  /** Database migrations owned by a package, applied in version order. */
  registerMigrations(owner: string, migrations: readonly Migration[]): void;
  /**
   * Called once after every module registered, the database is open and
   * migrated and every service is provided, before windows are restored.
   * Use it for work that starts with the app, such as a scheduler.
   */
  onReady(listener: () => void | Promise<void>): void;
  /** Called before the app quits. Use it to flush state and stop child processes. */
  onShutdown(listener: () => void | Promise<void>): void;
  /** Makes a service available to other main modules. One provider per name. */
  provide<K extends keyof MainServices>(name: K, service: MainServices[K]): void;
  /** Looks up a service. Throws if no module provided it. Call it when handling a request, not during register(). */
  service<K extends keyof MainServices>(name: K): MainServices[K];
}

/**
 * Decides which files and folders renderers may read and write. A renderer
 * can only reach a path the user chose in a dialog, dropped on a window, or
 * that lies inside an open project folder. Provided by packages/files.
 */
export interface PathAccess {
  /** True if `path` (absolute) is inside a granted file or folder. */
  isAllowed(path: string): boolean;
  /** Adds a file or folder chosen by the user. Persisted across restarts. */
  grant(path: string): void;
  /** The open project folders, absolute. */
  projectFolders(): readonly string[];
}

/** Holds settings registered with registerSetting. Provided by packages/workspace. */
export interface SettingsStore {
  get<T>(key: string): T;
  set(key: string, value: unknown): void;
  onChange(key: string, listener: (value: unknown) => void): () => void;
}

/**
 * Stores passwords, passphrases and tokens. Provided by packages/vault.
 * Values are encrypted at rest with the OS key store (safeStorage) or with the
 * master-password vault. Nothing here is ever sent to a renderer.
 */
export interface SecretStore {
  /** False when secrets cannot be read or saved now: the vault is locked, or no backend exists. */
  available(): boolean;
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  delete(key: string): Promise<void>;
  /** Deletes every secret whose key starts with `prefix`, e.g. "ssh:<profileId>:". */
  deletePrefix(prefix: string): Promise<void>;
  /**
   * Encrypts data that is not a secret by itself but may contain one, such as
   * terminal scrollback. Throws when available() is false.
   */
  seal(data: string): Uint8Array;
  /** Reverses seal(). Throws if the data was not sealed on this machine or by this vault. */
  unseal(data: Uint8Array): string;
}

export interface MainServices {
  paths: PathAccess;
  settings: SettingsStore;
  secrets: SecretStore;
  /** Provided by packages/ssh (M3). */
  remoteHost: RemoteHostAccess;
  /** Provided by packages/ssh (M3). */
  sshProfiles: SshProfileWriter;
  /** Provided by packages/transfer (M3). */
  transferSites: TransferSiteWriter;
  /** Provided by the desktop app after the database opens (M4). Use it from onReady on. */
  database: SqlDatabase;
  /** Provided by packages/files. */
  fileWrites: OwnFileWrites;
  /** Provided by packages/files (0.8.5). */
  recentFiles: RecentFilesAccess;
  /** Provided by packages/vnc (M5.10). */
  vncProfiles: VncProfileReader;
}

/** Reads saved VNC connections, for matching an address to one (M5.10). */
export interface VncProfileReader {
  list(): Promise<readonly VncProfile[]>;
}

/**
 * The recently opened files list (0.8.5), kept in main. The application menu
 * shows it, and the desktop app marks files the OS asked it to open as picks.
 */
export interface RecentFilesAccess {
  /** Newest first. Empty when the list is turned off. */
  list(): readonly RecentFile[];
  /**
   * Marks a file the user picked outside a dialog (the OS opened it), so a
   * later recent:opened for it is accepted. Grants it as well.
   */
  notePicked(path: string): void;
  /**
   * Grants access to an entry and returns its path. Takes a missing file off
   * the list and returns null.
   */
  open(id: string): Promise<string | null>;
  clear(): void;
  /** Called after any change to the list. Returns a function that stops listening. */
  onChange(listener: () => void): () => void;
}

/**
 * Tells the file watchers about a write the app made outside an editor tab,
 * so an open tab without unsaved changes takes the new text without asking.
 */
export interface OwnFileWrites {
  /** `mtimeMs` is the file's modified time right after the write. */
  noteWrite(path: string, mtimeMs: number): void;
}

export interface MainModule {
  readonly id: string;
  register(registry: MainRegistry): void | Promise<void>;
}
