import { FitAddon } from '@xterm/addon-fit';
import { WebglAddon } from '@xterm/addon-webgl';
import { Terminal } from '@xterm/xterm';
import '@xterm/xterm/css/xterm.css';
import type {
  ContextMenuRequest,
  ContextMenuResult,
  CreateTerminalView,
  SettingsAccess,
  TerminalView,
} from '@boafodesk/contracts';
import { parseOsc7 } from './osc7';
import { countLines, hasMultipleLines } from './paste';
import {
  DEFAULT_FONT_FAMILY,
  DEFAULT_FONT_SIZE,
  FONT_FAMILY_KEY,
  FONT_SIZE_KEY,
  GPU_RENDERING_KEY,
  fontFamilySchema,
  fontSizeSchema,
} from './settings';
import { onThemeChange, readTerminalTheme } from './xterm-theme';

export { parseOsc7 } from './osc7';

/** The words in the confirm that shows before a multi-line paste. */
export interface PasteText {
  title(lineCount: number): string;
  description: string;
  paste: string;
  cancel: string;
}

const DEFAULT_PASTE_TEXT: PasteText = {
  title: (lineCount) => `Paste ${lineCount} lines?`,
  description: 'The shell runs each line as it arrives. Check the text first.',
  paste: 'Paste',
  cancel: 'Cancel',
};

let pasteText: PasteText = DEFAULT_PASTE_TEXT;
let settings: SettingsAccess | null = null;

/** Sets the translated words for the paste confirm. Views read them when they ask. */
export function setTerminalViewText(text: PasteText): void {
  pasteText = text;
}

/** The labels of the terminal's right-click menu. */
export interface TerminalMenuText {
  copy: string;
  paste: string;
  selectAll: string;
  clear: string;
}

let menuText: TerminalMenuText = {
  copy: 'Copy',
  paste: 'Paste',
  selectAll: 'Select all',
  clear: 'Clear',
};

/** Sets the translated labels of the right-click menu. */
export function setTerminalMenuText(text: TerminalMenuText): void {
  menuText = text;
}

/** The xterm.js terminal of each open view, by its element. */
const terminals = new WeakMap<Element, Terminal>();

/**
 * The right-click menu for a point in a terminal view, or undefined when the
 * point is not in one. While the program in the terminal reads the mouse, a
 * plain right-click belongs to it and shows no menu; Shift+right-click does.
 * Copy and paste are roles that main runs on the focused element, which is
 * xterm.js's textarea: its copy handler puts the terminal selection on the
 * clipboard, and a paste goes through the multi-line paste confirm.
 */
export function terminalContextMenu(request: ContextMenuRequest): ContextMenuResult | undefined {
  const element = request.target?.closest('.xterm');
  const term = element ? terminals.get(element) : undefined;
  if (!term) return undefined;
  if (request.source === 'mouse' && !request.shiftKey && term.modes.mouseTrackingMode !== 'none') {
    return null;
  }
  term.focus();
  const text = menuText;
  return [
    { id: 'terminal.copy', label: text.copy, role: 'copy', enabled: term.hasSelection() },
    { id: 'terminal.paste', label: text.paste, role: 'paste' },
    { type: 'separator' },
    {
      id: 'terminal.selectAll',
      label: text.selectAll,
      run: () => {
        term.selectAll();
        term.focus();
      },
    },
    {
      id: 'terminal.clear',
      label: text.clear,
      run: () => {
        term.clear();
        term.focus();
      },
    },
  ];
}

/**
 * Gives views access to the terminal.fontSize and terminal.fontFamily
 * settings. Views created afterwards use them and follow later changes. Call
 * it from a tab's render(), where the workbench services are known.
 */
export function setTerminalViewSettings(access: SettingsAccess | null): void {
  settings = access;
}

function readFontSize(access: SettingsAccess | null): number {
  const parsed = fontSizeSchema.safeParse(access?.get(FONT_SIZE_KEY));
  return parsed.success ? parsed.data : DEFAULT_FONT_SIZE;
}

function readFontFamily(access: SettingsAccess | null): string {
  const parsed = fontFamilySchema.safeParse(access?.get(FONT_FAMILY_KEY));
  return parsed.success ? parsed.data : DEFAULT_FONT_FAMILY;
}

/**
 * Turns on the WebGL renderer. When WebGL is missing, or the graphics context
 * is lost later, the addon is dropped and xterm.js draws with the DOM renderer.
 */
function enableWebgl(term: Terminal): void {
  try {
    const addon = new WebglAddon();
    addon.onContextLoss(() => addon.dispose());
    term.loadAddon(addon);
  } catch {
    // No WebGL here: the DOM renderer stays.
  }
}

/**
 * How long the size must hold still before the owner hears of it. A tab
 * strip that changes rows, or a split being dragged, resizes the view many
 * times in a row; the process behind it gets only the size it settles at.
 */
export const RESIZE_SETTLE_MS = 100;

const PREVIEW_LINES = 6;
const PREVIEW_COLUMNS = 160;
let dialogCount = 0;

function previewOf(text: string): string {
  const lines = text.split(/\r\n|\r|\n/);
  const shown = lines.slice(0, PREVIEW_LINES).map((line) => {
    return line.length > PREVIEW_COLUMNS ? `${line.slice(0, PREVIEW_COLUMNS)}...` : line;
  });
  if (lines.length > PREVIEW_LINES) shown.push('...');
  return shown.join('\n');
}

/**
 * Shows the paste confirm over `host`. Resolves true on Paste and false on
 * Cancel or Escape. `dismiss` closes it as cancelled, e.g. when the view goes away.
 */
function askToPaste(
  host: HTMLElement,
  text: string,
  words: PasteText,
): { answer: Promise<boolean>; dismiss(): void } {
  const document = host.ownerDocument;
  const id = `terminal-paste-${(dialogCount += 1)}`;
  const overlay = document.createElement('div');
  Object.assign(overlay.style, {
    position: 'absolute',
    inset: '0',
    zIndex: '10',
    display: 'flex',
    alignItems: 'flex-start',
    justifyContent: 'center',
    padding: '16px',
    background: 'var(--kd-overlay-bg)',
  });

  const panel = document.createElement('div');
  panel.setAttribute('role', 'alertdialog');
  panel.setAttribute('aria-modal', 'true');
  panel.setAttribute('aria-labelledby', `${id}-title`);
  panel.setAttribute('aria-describedby', `${id}-text`);
  Object.assign(panel.style, {
    maxWidth: '100%',
    width: '560px',
    boxSizing: 'border-box',
    padding: '12px 16px',
    background: 'var(--kd-menu-bg)',
    color: 'var(--kd-text)',
    border: '1px solid var(--kd-border)',
    borderRadius: '6px',
    font: '13px system-ui, sans-serif',
  });

  const title = document.createElement('div');
  title.id = `${id}-title`;
  title.textContent = words.title(countLines(text));
  title.style.fontWeight = '600';

  const description = document.createElement('div');
  description.id = `${id}-text`;
  description.textContent = words.description;
  description.style.margin = '4px 0 8px';

  const preview = document.createElement('pre');
  preview.textContent = previewOf(text);
  Object.assign(preview.style, {
    margin: '0 0 12px',
    padding: '8px',
    maxHeight: '160px',
    overflow: 'auto',
    background: 'var(--kd-code-bg)',
    border: '1px solid var(--kd-border)',
    font: '12px ui-monospace, Menlo, Consolas, monospace',
  });

  const buttons = document.createElement('div');
  Object.assign(buttons.style, { display: 'flex', justifyContent: 'flex-end', gap: '8px' });
  const cancel = document.createElement('button');
  const paste = document.createElement('button');
  for (const [button, label] of [
    [cancel, words.cancel],
    [paste, words.paste],
  ] as const) {
    button.type = 'button';
    button.textContent = label;
    Object.assign(button.style, {
      padding: '4px 14px',
      font: 'inherit',
      color: 'inherit',
      background: 'var(--kd-button-bg)',
      border: '1px solid var(--kd-button-border)',
      borderRadius: '4px',
      cursor: 'pointer',
    });
  }
  buttons.append(cancel, paste);
  panel.append(title, description, preview, buttons);
  overlay.append(panel);

  let finish: (value: boolean) => void = () => undefined;
  const answer = new Promise<boolean>((resolve) => {
    finish = (value) => {
      overlay.remove();
      resolve(value);
    };
  });
  const settle = (value: boolean): void => finish(value);

  cancel.addEventListener('click', () => settle(false));
  paste.addEventListener('click', () => settle(true));
  overlay.addEventListener('keydown', (event) => {
    event.stopPropagation();
    if (event.key === 'Escape') {
      event.preventDefault();
      settle(false);
    } else if (event.key === 'Tab') {
      event.preventDefault();
      (document.activeElement === paste ? cancel : paste).focus();
    }
  });
  overlay.addEventListener('mousedown', (event) => event.stopPropagation());

  host.append(overlay);
  paste.focus();
  return { answer, dismiss: () => settle(false) };
}

/** An xterm.js screen with no process behind it. See CreateTerminalView. */
export const createTerminalView: CreateTerminalView = (host, options) => {
  const access = settings;
  const doc = host.ownerDocument;
  const term = new Terminal({
    cursorBlink: true,
    fontFamily: readFontFamily(access),
    fontSize: readFontSize(access),
    scrollback: 5000,
    theme: readTerminalTheme(doc),
  });
  const fit = new FitAddon();
  term.loadAddon(fit);
  term.open(host);
  if (term.element) terminals.set(term.element, term);
  // Off for broken graphics drivers, and in end-to-end tests, which read the
  // rows from the DOM renderer.
  if (access?.get<unknown>(GPU_RENDERING_KEY) !== false) enableWebgl(term);
  if (host.ownerDocument.defaultView?.getComputedStyle(host).position === 'static') {
    host.style.position = 'relative';
  }

  let disposed = false;
  let dismissPaste: (() => void) | null = null;
  let reported = { cols: term.cols, rows: term.rows };
  let resizeTimer: ReturnType<typeof setTimeout> | null = null;

  const reportSize = (): void => {
    resizeTimer = null;
    if (disposed || (term.cols === reported.cols && term.rows === reported.rows)) return;
    reported = { cols: term.cols, rows: term.rows };
    options.onResize(term.cols, term.rows);
  };

  const refit = (): void => {
    if (disposed || host.clientWidth === 0 || host.clientHeight === 0) return;
    fit.fit();
  };

  const onPaste = (event: ClipboardEvent): void => {
    const text = event.clipboardData?.getData('text/plain') ?? '';
    if (!hasMultipleLines(text)) return;
    event.preventDefault();
    event.stopPropagation();
    if (dismissPaste) return;
    const dialog = askToPaste(host, text, pasteText);
    dismissPaste = dialog.dismiss;
    void dialog.answer.then((confirmed) => {
      dismissPaste = null;
      if (disposed) return;
      if (confirmed) term.paste(text);
      term.focus();
    });
  };
  host.addEventListener('paste', onPaste, true);

  const subscriptions = [
    term.onData((data) => options.onInput(data)),
    term.onResize(() => {
      if (resizeTimer !== null) clearTimeout(resizeTimer);
      resizeTimer = setTimeout(reportSize, RESIZE_SETTLE_MS);
    }),
    term.onTitleChange((title) => options.onTitle?.(title)),
    term.parser.registerOscHandler(7, (data) => {
      const parsed = parseOsc7(data);
      if (parsed) options.onCwd?.(parsed.path, parsed.host);
      return true;
    }),
    // A program must not write to the clipboard: the sequence is read and dropped.
    term.parser.registerOscHandler(52, () => true),
    {
      dispose: onThemeChange(doc, () => {
        term.options.theme = readTerminalTheme(doc);
      }),
    },
  ];
  if (access) {
    subscriptions.push({
      dispose: access.onChange(FONT_SIZE_KEY, () => {
        term.options.fontSize = readFontSize(access);
        refit();
      }),
    });
    subscriptions.push({
      dispose: access.onChange(FONT_FAMILY_KEY, () => {
        term.options.fontFamily = readFontFamily(access);
        refit();
      }),
    });
  }

  const view: TerminalView = {
    get cols() {
      return term.cols;
    },
    get rows() {
      return term.rows;
    },
    write: (data) => term.write(data),
    notice: (text) => term.write(`\r\n\x1b[2m[${text}]\x1b[0m\r\n`),
    fit: refit,
    focus: () => term.focus(),
    clear: () => term.clear(),
    dispose: () => {
      if (disposed) return;
      dismissPaste?.();
      disposed = true;
      if (resizeTimer !== null) clearTimeout(resizeTimer);
      host.removeEventListener('paste', onPaste, true);
      for (const subscription of subscriptions) subscription.dispose();
      if (term.element) terminals.delete(term.element);
      term.dispose();
    },
  };
  return view;
};
