import type { ContextMenuRequest, ContextMenuResult } from './context-menu';
import type { Command } from './register';
import type { TabInstance } from './tab-kind';

/**
 * Services the workbench (packages/workspace) gives to commands, sidebar
 * views and other packages in a renderer. Packages never import the
 * workbench directly: they receive this object.
 */
export interface WorkbenchServices {
  /**
   * Opens a new tab of `kindId`. `init` goes to the kind's create(). Returns the
   * tab id. `split` opens it in a new group to the right of or below the active tab.
   * `first` puts it at the front of the window's first group instead.
   */
  openTab(
    kindId: string,
    init?: unknown,
    options?: { title?: string; split?: 'right' | 'below'; first?: boolean },
  ): string;
  /** Resolves once the window's saved tabs are restored (or restoring failed). */
  whenRestored(): Promise<void>;
  /**
   * Opens a file in the right tab kind (see FileHandler), or focuses the tab
   * that already shows it. Rejects if no handler accepts the file.
   */
  openFile(path: string, options?: { location?: TextLocation; kindId?: string }): Promise<void>;
  /** The focused tab of this window, or null. */
  activeTab(): ActiveTab | null;
  onActiveTabChange(listener: (tab: ActiveTab | null) => void): () => void;
  /** All open tabs of this window. */
  listTabs(): readonly ActiveTab[];
  focusTab(tabId: string): void;

  listCommands(): readonly Command[];
  runCommand(id: string): Promise<void>;

  /** Shows a modal list with a filter box. Resolves with the chosen item, or null on Escape. */
  showQuickPick<T>(options: QuickPickOptions<T>): Promise<T | null>;
  /** One-line message in the status bar. null clears it. */
  showStatus(message: string | null): void;
  /** A named item in the status bar (e.g. word count). null removes it. */
  setStatusItem(id: string, text: string | null): void;
  /** Opens a sidebar view by id and focuses it. */
  showSidebarView(viewId: string): void;

  /** Translates "<namespace>:<key>", e.g. a Command.titleKey. */
  translate(key: string, values?: Record<string, string | number>): string;

  readonly settings: SettingsAccess;
  /** Project folders open in this app (shared by all windows). */
  readonly projects: ProjectAccess;
}

export interface ActiveTab {
  readonly tabId: string;
  readonly kindId: string;
  readonly title: string;
  /** null while the tab has not rendered yet or failed to render. */
  readonly instance: TabInstance | null;
}

/** 1-based line, 1-based column. */
export interface TextLocation {
  readonly line: number;
  readonly column?: number;
}

export interface QuickPickItem<T> {
  readonly label: string;
  /** Shown dimmed after the label, e.g. a folder path or a keybinding. */
  readonly detail?: string;
  readonly value: T;
}

export interface QuickPickOptions<T> {
  readonly placeholder: string;
  /** Text already in the filter box. */
  readonly initialQuery?: string;
  /**
   * Called on every change of the filter text (debounced by the workbench).
   * Returns items already filtered and ranked; the workbench shows them in order.
   */
  items(query: string): readonly QuickPickItem<T>[] | Promise<readonly QuickPickItem<T>[]>;
}

export interface SettingsAccess {
  get<T>(key: string): T;
  set(key: string, value: unknown): Promise<void>;
  onChange(key: string, listener: (value: unknown) => void): () => void;
}

export interface ProjectAccess {
  list(): readonly string[];
  /** Asks the user for a folder and adds it. Resolves with the folder, or null if cancelled. */
  add(): Promise<string | null>;
  remove(path: string): Promise<void>;
  onChange(listener: (folders: readonly string[]) => void): () => void;
}

/**
 * Tells the workbench which tab kind opens which files. The handler with the
 * highest priority that accepts a file wins.
 */
export interface FileHandler {
  readonly kindId: string;
  readonly priority: number;
  /** Lower-case extensions without the dot, or '*' for any file. */
  readonly extensions: readonly string[] | '*';
  /** Files larger than this many bytes are not accepted. */
  readonly maxBytes?: number;
  /** State for a new tab showing `path`, passed to the kind's create(). */
  createInit(path: string, location?: TextLocation): unknown;
  /** The file a tab of this kind shows, from its serialized state, or null. */
  pathOf(state: unknown): string | null;
}

/** A panel in the sidebar, such as the file tree, outline or find in files. */
export interface SidebarView {
  readonly id: string;
  readonly titleKey: string;
  /** Lower number shows first. */
  readonly order: number;
  render(host: HTMLElement, services: WorkbenchServices, t: SidebarTranslate): SidebarViewInstance;
}

export type SidebarTranslate = (key: string, values?: Record<string, string | number>) => string;

export interface SidebarViewInstance {
  dispose(): void;
  focus?(): void;
  /** The view's right-click menu. Without it, text fields get the edit menu and nothing else does. */
  contextMenu?(request: ContextMenuRequest): ContextMenuResult;
}

/** An outline or symbol entry, e.g. a heading or a function. */
export interface DocumentSymbol {
  readonly name: string;
  /** Heading level or nesting depth, starting at 1. */
  readonly level: number;
  readonly kind: 'heading' | 'function' | 'class' | 'variable' | 'other';
  readonly location: TextLocation;
}

/** Context handed to Command.run(). */
export type CommandContext = WorkbenchServices;
