import { FitAddon } from '@xterm/addon-fit';
import { Terminal } from '@xterm/xterm';
import '@xterm/xterm/css/xterm.css';
import type { CreateTerminalView, TerminalView } from '@kentedesk/contracts';

/**
 * Parses an OSC 7 payload, "file://host/path" with percent-encoded path.
 * Returns null for anything else.
 */
export function parseOsc7(data: string): { host: string; path: string } | null {
  const match = /^file:\/\/([^/]*)(\/.*)$/.exec(data);
  if (!match) return null;
  try {
    return { host: match[1] ?? '', path: decodeURIComponent(match[2] ?? '/') };
  } catch {
    return null;
  }
}

/** An xterm.js screen with no process behind it. See CreateTerminalView. */
export const createTerminalView: CreateTerminalView = (host, options) => {
  const term = new Terminal({
    cursorBlink: true,
    fontFamily: 'ui-monospace, Menlo, Consolas, "DejaVu Sans Mono", monospace',
    fontSize: 13,
    scrollback: 5000,
  });
  const fit = new FitAddon();
  term.loadAddon(fit);
  term.open(host);

  const subscriptions = [
    term.onData((data) => options.onInput(data)),
    term.onResize(({ cols, rows }) => options.onResize(cols, rows)),
    term.onTitleChange((title) => options.onTitle?.(title)),
    term.parser.registerOscHandler(7, (data) => {
      const parsed = parseOsc7(data);
      if (parsed) options.onCwd?.(parsed.path, parsed.host);
      return true;
    }),
  ];

  let disposed = false;
  const view: TerminalView = {
    get cols() {
      return term.cols;
    },
    get rows() {
      return term.rows;
    },
    write: (data) => term.write(data),
    notice: (text) => term.write(`\r\n\x1b[2m[${text}]\x1b[0m\r\n`),
    fit: () => {
      if (disposed || host.clientWidth === 0 || host.clientHeight === 0) return;
      fit.fit();
    },
    focus: () => term.focus(),
    clear: () => term.clear(),
    dispose: () => {
      if (disposed) return;
      disposed = true;
      for (const subscription of subscriptions) subscription.dispose();
      term.dispose();
    },
  };
  return view;
};
