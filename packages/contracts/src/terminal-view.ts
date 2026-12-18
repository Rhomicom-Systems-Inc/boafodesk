/**
 * A terminal screen without a process behind it. packages/terminal implements
 * it (`@boafodesk/terminal/view`) and uses it for local shells; packages/ssh
 * uses it for SSH tabs. The owner of the view moves data in and out.
 */
export interface TerminalViewOptions {
  /** Keys typed or text pasted by the user. */
  onInput(data: string): void;
  /** The view's size in cells changed. */
  onResize(cols: number, rows: number): void;
  /** The shell reported its folder with OSC 7. `cwd` is a decoded path. */
  onCwd?(cwd: string, host: string): void;
  /** The shell set the window title (OSC 0 or 2). */
  onTitle?(title: string): void;
}

export interface TerminalView {
  readonly cols: number;
  readonly rows: number;
  write(data: string): void;
  /** Writes a dimmed one-line note, e.g. "[Session ended]". */
  notice(text: string): void;
  /** Fits the view to its host element. Safe to call while hidden. */
  fit(): void;
  /** Redraws every row once the view is visible, retrying across hidden animation frames. */
  redraw(): void;
  focus(): void;
  clear(): void;
  dispose(): void;
}

export type CreateTerminalView = (host: HTMLElement, options: TerminalViewOptions) => TerminalView;
