import type { z } from 'zod';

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
}

export interface TabContext {
  readonly tabId: string;
  setTitle(title: string): void;
  setDirty(dirty: boolean): void;
  /** Translate a key in the kind's own namespace. */
  t(key: string, values?: Record<string, string | number>): string;
}
