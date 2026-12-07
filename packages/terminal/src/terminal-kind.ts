import { FitAddon } from '@xterm/addon-fit';
import { Terminal } from '@xterm/xterm';
import '@xterm/xterm/css/xterm.css';
import { z } from 'zod';
import type { KentedeskApi, TabContext, TabInstance, TabKind } from '@kentedesk/contracts';

export const terminalStateSchema = z.object({
  sessionId: z.string().min(1).max(128).optional(),
  cwd: z.string().max(4096).optional(),
});
export type TerminalState = z.infer<typeof terminalStateSchema>;

/**
 * A terminal tab instance. `dispose()` only detaches the view, so the shell
 * keeps running in the pty host and another window can attach to it. `close()`
 * is for when the user closes the tab: it ends the shell, then disposes.
 */
export interface TerminalInstance extends TabInstance<TerminalState> {
  close(): void;
}

function kentedesk(): KentedeskApi {
  return (window as unknown as { kentedesk: KentedeskApi }).kentedesk;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function mountTerminal(host: HTMLElement, initial: TerminalState, context: TabContext) {
  const api = kentedesk();
  const term = new Terminal({
    cursorBlink: true,
    fontFamily: 'ui-monospace, Menlo, Consolas, "DejaVu Sans Mono", monospace',
    fontSize: 13,
    scrollback: 5000,
  });
  const fit = new FitAddon();
  term.loadAddon(fit);
  term.open(host);

  let sessionId = initial.sessionId;
  let attached = false;
  let disposed = false;

  const notice = (text: string): void => {
    term.write(`\r\n\x1b[2m[${text}]\x1b[0m\r\n`);
  };

  const reportError = (error: unknown): void => {
    if (!disposed) notice(context.t('error', { message: errorText(error) }));
  };

  const refit = (): void => {
    if (disposed || host.clientWidth === 0 || host.clientHeight === 0) return;
    try {
      fit.fit();
    } catch (error) {
      reportError(error);
    }
  };

  // Output is ignored until attach returns: everything earlier is in the
  // scrollback that attach hands back, so nothing is shown twice.
  const offData = api.on('pty:data', (payload) => {
    if (attached && payload.sessionId === sessionId) term.write(payload.data);
  });
  const offExit = api.on('pty:exit', (payload) => {
    if (payload.sessionId !== sessionId) return;
    attached = false;
    sessionId = undefined;
    notice(context.t('exited', { code: payload.exitCode }));
  });

  const onInput = term.onData((data) => {
    if (!attached || !sessionId) return;
    api.invoke('pty:write', { sessionId, data }).catch(reportError);
  });
  const onResize = term.onResize(({ cols, rows }) => {
    if (!attached || !sessionId) return;
    api.invoke('pty:resize', { sessionId, cols, rows }).catch(reportError);
  });

  const observer = new ResizeObserver(refit);
  observer.observe(host);

  const start = async (): Promise<void> => {
    refit();
    if (!sessionId) {
      const spawned = await api.invoke('pty:spawn', {
        cols: term.cols,
        rows: term.rows,
        ...(initial.cwd ? { cwd: initial.cwd } : {}),
      });
      if (disposed) {
        await api.invoke('pty:kill', { sessionId: spawned.sessionId });
        return;
      }
      sessionId = spawned.sessionId;
    }
    const result = await api.invoke('pty:attach', { sessionId });
    if (disposed) return;
    if (!result) {
      sessionId = undefined;
      notice(context.t('ended'));
      return;
    }
    term.write(result.scrollback);
    attached = true;
    await api.invoke('pty:resize', { sessionId, cols: term.cols, rows: term.rows });
  };
  start().catch(reportError);

  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    attached = false;
    observer.disconnect();
    offData();
    offExit();
    onInput.dispose();
    onResize.dispose();
    term.dispose();
  };

  const instance: TerminalInstance = {
    serialize: () => ({
      ...(sessionId ? { sessionId } : {}),
      ...(initial.cwd ? { cwd: initial.cwd } : {}),
    }),
    dispose,
    close: () => {
      const id = sessionId;
      dispose();
      if (id) {
        api.invoke('pty:kill', { sessionId: id }).catch((error: unknown) => {
          console.error('Could not end terminal session:', error);
        });
      }
    },
    focus: () => term.focus(),
    layout: () => refit(),
  };
  return instance;
}

export const terminalKind: TabKind<TerminalState> = {
  id: 'terminal',
  titleKey: 'title',
  stateSchema: terminalStateSchema,
  create: (init) => terminalStateSchema.parse(init ?? {}),
  restore: (saved) => terminalStateSchema.parse(saved),
  render: mountTerminal,
};
