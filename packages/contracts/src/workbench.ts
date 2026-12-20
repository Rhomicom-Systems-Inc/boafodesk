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
   * `background` leaves the active tab active, unless the group it opens in is empty.
   */
  openTab(
    kindId: string,
    init?: unknown,
    options?: { title?: string; split?: 'right' | 'below'; first?: boolean; background?: boolean },
  ): string;
  /** Resolves once the window's saved tabs are restored (or restoring failed). */
  whenRestored(): Promise<void>;
  /**
   * Opens a file in the right tab kind (see FileHandler), or focuses the tab
   * that already shows it. With `kindId`, only a tab of that kind counts as
   * already showing it. `split` opens a new tab in a new group to the right of
   * or below the active tab. With `preview`, a new tab takes the place of the
   * active group's preview tab and is the preview tab itself, until the user
   * edits it or keeps it open. Without it, a preview tab that already shows
   * the file is kept open. With `peek` as well as `preview`, the keyboard focus
   * stays where it is, nothing shows in the status bar, and nothing opens when
   * that would take more than the active group's preview tab: when preview tabs
   * are off, when the current one cannot be replaced, when another group shows
   * the file, or when the user opened or chose another tab meanwhile. Rejects if no handler accepts the file, and with
   * FileTooLargeError when the handler that would win refuses it by size
   * (see FileHandler.finalWhenTooLarge).
   */
  openFile(
    path: string,
    options?: {
      location?: TextLocation;
      kindId?: string;
      split?: 'right' | 'below';
      preview?: boolean;
      peek?: boolean;
    },
  ): Promise<void>;
  /**
   * Lists every tab kind whose handler accepts the file and opens it in the
   * one the user picks. Resolves without opening anything if cancelled.
   */
  openFileWith(path: string): Promise<void>;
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

/** A page of a paged document such as a PDF, 1-based (M5.9). */
export interface PageLocation {
  readonly page: number;
  /** Fraction of the page height to scroll to, 0 for the top. */
  readonly top?: number;
}

/** Where reveal() moves to. Text tabs get a TextLocation, paged viewers a PageLocation. */
export type RevealLocation = TextLocation | PageLocation;

export function isPageLocation(location: RevealLocation): location is PageLocation {
  return 'page' in location;
}

/**
 * openFile() rejects with this when the handler that would open the file
 * refuses it by size and is final (FileHandler.finalWhenTooLarge) and no
 * binary view is registered. From M5.16 the workbench opens such a file in
 * the binary view instead, with the reason in the status bar.
 */
export class FileTooLargeError extends Error {
  constructor(
    readonly path: string,
    readonly kindId: string,
    readonly maxBytes: number,
    /** Translated message. The workbench passes its own. */
    message = 'This file is too large to view',
  ) {
    super(message);
    this.name = 'FileTooLargeError';
  }
}

/**
 * A text tab's load rejects with this when `file:read` answers
 * `{ reason: 'binary' }` (M5.16), so the tab can offer Open in binary view.
 */
export class FileLooksBinaryError extends Error {
  constructor(
    readonly path: string,
    message = 'This file looks binary, so it is not opened as text',
  ) {
    super(message);
    this.name = 'FileLooksBinaryError';
  }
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
  /**
   * When this handler would win for the file's extension but the file is over
   * maxBytes, the workbench refuses the file with FileTooLargeError instead of
   * falling through to a lower handler (M5.9 viewers, so a large PDF does not
   * reach the code editor and fail as binary).
   */
  readonly finalWhenTooLarge?: boolean;
  /**
   * The kind decodes the file as text to edit it (code and Markdown
   * editors). From M5.16, when `file:stat` says a file looks binary and no
   * tab kind was asked for, the workbench opens the binary view instead of a
   * handler with this set.
   */
  readonly readsText?: boolean;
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
  readonly location: RevealLocation;
}

/** Context handed to Command.run(). */
export type CommandContext = WorkbenchServices;
