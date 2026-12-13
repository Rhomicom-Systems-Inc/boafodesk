import type { z } from 'zod';
import type { ContextMenuRequest, ContextMenuResult } from './context-menu';
import type { DocumentSymbol, RevealLocation, WorkbenchServices } from './workbench';

/**
 * A tab kind is one kind of tab (markdown, code, terminal, ssh, ...). Every
 * kind implements this interface and registers itself through its package's
 * `register()` entry. This is also the future plugin seam.
 *
 * Kinds render into a plain DOM element so that DOM-based libraries (xterm.js,
 * CodeMirror, Milkdown) do not need a React wrapper, and so that the tab
 * system does not care which framework a kind uses.
 */
export interface TabKind<State = unknown> {
  /** Stable id, stored in saved sessions. Never rename. */
  readonly id: string;
  /** i18n key for the default tab title. */
  readonly titleKey: string;
  /** Validates state read back from disk or received from another window. */
  readonly stateSchema: z.ZodType<State>;
  /** Initial state for a new tab of this kind. */
  create(init?: Partial<State>): State;
  /**
   * Turns saved or transferred state into state this version understands.
   * Throw if the state cannot be used; the tab then shows an error placeholder.
   */
  restore(saved: unknown): State;
  /** Mounts the tab into `host`. Called once per tab per window. */
  render(host: HTMLElement, state: State, context: TabContext): TabInstance<State>;
}

export interface TabInstance<State = unknown> {
  /** Current state, small enough to write to the session file. */
  serialize(): State;
  /** Unmounts and frees resources. Must not end live sessions owned by main. */
  dispose(): void;
  /**
   * Called when the user closes the tab, before dispose. Ends what main holds
   * for it, such as a pty session or an unsaved buffer. Never called when the
   * tab moves to another window.
   */
  close?(): void | Promise<void>;
  focus?(): void;
  /** Called after the host element changes size. */
  layout?(width: number, height: number): void;
  /** True while the tab has changes that are not saved to a file. */
  isDirty?(): boolean;
  /** Saves to the tab's file, asking for a path if it has none. Resolves false if cancelled or failed. */
  save?(): Promise<boolean>;
  /** Saves to a new path the user picks. Resolves false if cancelled or failed. */
  saveAs?(): Promise<boolean>;
  /** The whole text, for kinds that hold a document. */
  getText?(): string;
  /** The file the tab shows, or null for an untitled document. */
  getPath?(): string | null;
  /** Outline entries (headings, functions). Call context.symbolsChanged() when they change. */
  getSymbols?(): readonly DocumentSymbol[];
  /**
   * Moves the cursor to a location and scrolls it into view. Text tabs get a
   * TextLocation and paged viewers a PageLocation. A tab ignores the other kind.
   */
  reveal?(location: RevealLocation): void;
  /** For tabs on a remote connection (SSH). The SFTP sidebar uses it. Null while not connected. */
  remote?(): RemoteTabInfo | null;
  /**
   * What closing the tab would end besides unsaved changes (isDirty covers
   * those): a running program, a live SSH session, active transfers. The
   * workbench lists them in one confirmation before a bulk close.
   */
  closeRisks?(): readonly CloseRisk[] | Promise<readonly CloseRisk[]>;
  /**
   * The right-click menu for a point in the tab. Absent means the workbench
   * default: the edit menu over text fields, otherwise the tab's own actions.
   * Must be synchronous: the workbench decides inside the DOM contextmenu
   * event whether to cancel it.
   */
  contextMenu?(request: ContextMenuRequest): ContextMenuResult;
  /**
   * Resolves to the init for a new tab of the same kind that starts like this one: the
   * same shell or connection, in the same folder. The workbench passes it to
   * the kind's create() and opens the tab next to this one. Absent means the
   * tab cannot be duplicated. Running programs, shell variables, history and
   * scrollback are never carried over.
   */
  duplicate?(): Promise<unknown>;
}

/** Something a tab would lose when closed, besides unsaved changes. */
export interface CloseRisk {
  readonly kind: 'process' | 'ssh' | 'transfer';
  /** Translated, short, e.g. "vim is running" or "3 transfers in progress". */
  readonly label: string;
}

/** What a tab on a remote connection tells the SFTP sidebar. */
export interface RemoteTabInfo {
  readonly connectionId: string;
  /** The remote shell's folder, last reported with OSC 7, or null if it never reported one. */
  cwd(): string | null;
  onCwdChange(listener: (cwd: string) => void): () => void;
  /** Types text into the remote shell, e.g. the snippet that turns on OSC 7. */
  sendText(text: string): void;
}

export interface TabContext {
  readonly tabId: string;
  setTitle(title: string): void;
  setDirty(dirty: boolean): void;
  /** Tells the workbench that getSymbols() would now return something else. */
  symbolsChanged(): void;
  /** Tells the workbench the tab's state changed, so the session file is written again. */
  stateChanged(): void;
  /** Workbench services for this window. */
  readonly services: WorkbenchServices;
  /** Translate a key in the kind's own namespace. */
  t(key: string, values?: Record<string, string | number>): string;
}
