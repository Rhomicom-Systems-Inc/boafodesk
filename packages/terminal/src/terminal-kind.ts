import { z } from 'zod';
import type { TabContext, TabInstance, TabKind } from '@boafodesk/contracts';
import { boafodesk } from './api';
import {
  createTerminalView,
  setTerminalMenuText,
  setTerminalViewSettings,
  setTerminalViewText,
  terminalContextMenu,
} from './view';

export const terminalStateSchema = z.object({
  sessionId: z.string().min(1).max(128).optional(),
  cwd: z.string().max(4096).optional(),
  /** Stable id of this tab. Main saves the folder and scrollback under it when the app quits. */
  restoreId: z.string().min(1).max(128).optional(),
  /** An id from pty:shells. Absent means the default shell. */
  shellId: z.string().min(1).max(256).optional(),
});
export type TerminalState = z.infer<typeof terminalStateSchema>;

/**
 * A terminal tab instance. `dispose()` only detaches the view, so the shell
 * keeps running in the pty host and another window can attach to it. `close()`
 * is for when the user closes the tab: it ends the shell.
 */
export type TerminalInstance = TabInstance<TerminalState>;

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function withRestoreId(state: TerminalState): TerminalState {
  return state.restoreId ? state : { ...state, restoreId: crypto.randomUUID() };
}

function mountTerminal(host: HTMLElement, initial: TerminalState, context: TabContext) {
  const api = boafodesk();
  const state: TerminalState = withRestoreId(initial);
  let attached = false;
  let disposed = false;

  host.classList.add('kd-terminal-host');

  setTerminalViewSettings(context.services.settings);
  setTerminalViewText({
    title: (lineCount) => context.t('pasteTitle', { count: lineCount }),
    description: context.t('pasteDescription'),
    paste: context.t('pasteConfirm'),
    cancel: context.t('pasteCancel'),
  });
  setTerminalMenuText({
    copy: context.t('menuCopy'),
    paste: context.t('menuPaste'),
    selectAll: context.t('menuSelectAll'),
    clear: context.t('menuClear'),
  });

  const view = createTerminalView(host, {
    onInput: (data) => {
      const sessionId = state.sessionId;
      if (!attached || !sessionId) return;
      api.invoke('pty:write', { sessionId, data }).catch(reportError);
    },
    onResize: (cols, rows) => {
      const sessionId = state.sessionId;
      if (!attached || !sessionId) return;
      api.invoke('pty:resize', { sessionId, cols, rows }).catch(reportError);
    },
    onCwd: (cwd) => {
      if (state.cwd === cwd) return;
      state.cwd = cwd;
      context.stateChanged();
    },
    onTitle: (title) => context.setTitle(title),
  });

  function reportError(error: unknown): void {
    if (!disposed) view.notice(context.t('error', { message: errorText(error) }));
  }

  // Output is ignored until attach returns: everything earlier is in the
  // scrollback that attach hands back, so nothing is shown twice.
  const offData = api.on('pty:data', (payload) => {
    if (attached && payload.sessionId === state.sessionId) view.write(payload.data);
  });
  const offExit = api.on('pty:exit', (payload) => {
    if (payload.sessionId !== state.sessionId) return;
    attached = false;
    delete state.sessionId;
    context.stateChanged();
    view.notice(context.t('exited', { code: payload.exitCode }));
  });
  const offActiveTab = context.services.onActiveTabChange((active) => {
    if (!disposed && active?.tabId === context.tabId) view.redraw();
  });

  const observer = new ResizeObserver(() => {
    try {
      view.fit();
    } catch (error) {
      reportError(error);
    }
  });
  observer.observe(host);

  /** Starts a new shell. Shows the saved scrollback of the previous run first, if main has one. */
  const spawn = async (): Promise<string | null> => {
    const spawned = await api.invoke('pty:spawn', {
      cols: view.cols,
      rows: view.rows,
      ...(state.cwd ? { cwd: state.cwd } : {}),
      ...(state.shellId ? { shellId: state.shellId } : {}),
      ...(state.restoreId ? { restoreId: state.restoreId } : {}),
    });
    if (disposed) {
      await api.invoke('pty:kill', { sessionId: spawned.sessionId });
      return null;
    }
    state.sessionId = spawned.sessionId;
    if (spawned.restored) {
      state.cwd = spawned.restored.cwd;
      if (spawned.restored.scrollback) view.write(spawned.restored.scrollback);
      view.notice(context.t('restored'));
    }
    context.stateChanged();
    return spawned.sessionId;
  };

  const start = async (): Promise<void> => {
    view.fit();
    let sessionId = state.sessionId;
    let result = sessionId ? await api.invoke('pty:attach', { sessionId }) : null;
    if (disposed) return;
    if (!result) {
      // No live session: new tab, or the app restarted since the shell ran.
      const spawned = await spawn();
      if (spawned === null || disposed) return;
      sessionId = spawned;
      result = await api.invoke('pty:attach', { sessionId });
      if (disposed) return;
      if (!result) {
        delete state.sessionId;
        view.notice(context.t('ended'));
        return;
      }
    }
    if (!sessionId) return;
    view.write(result.scrollback);
    attached = true;
    await api.invoke('pty:resize', { sessionId, cols: view.cols, rows: view.rows });
  };
  start().catch(reportError);

  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    attached = false;
    host.classList.remove('kd-terminal-host');
    observer.disconnect();
    offData();
    offExit();
    offActiveTab();
    view.dispose();
  };

  const instance: TerminalInstance = {
    serialize: () => ({ ...state }),
    dispose,
    close: () => {
      const id = state.sessionId;
      dispose();
      if (id) {
        api.invoke('pty:kill', { sessionId: id }).catch((error: unknown) => {
          console.error('Could not end terminal session:', error);
        });
      }
    },
    focus: () => view.focus(),
    layout: () => view.fit(),
    closeRisks: async () => {
      const sessionId = state.sessionId;
      if (!attached || !sessionId) return [];
      const { busy, name } = await api.invoke('pty:foreground', { sessionId });
      if (!busy) return [];
      return [
        {
          kind: 'process',
          label: name ? context.t('closeRiskProcess', { name }) : context.t('closeRiskBusy'),
        },
      ];
    },
    contextMenu: (request) => terminalContextMenu(request) ?? null,
    duplicate: async (): Promise<Partial<TerminalState>> => {
      // Main knows the live shell's folder best. Without a live shell, the
      // last folder this tab heard of is the one it reported or started in.
      let cwd = state.cwd;
      const sessionId = state.sessionId;
      if (attached && sessionId) {
        try {
          cwd = (await api.invoke('pty:cwd', { sessionId })).cwd ?? cwd;
        } catch (error) {
          console.error('Could not read the terminal folder, using the last known one:', error);
        }
      }
      return {
        ...(cwd ? { cwd } : {}),
        ...(state.shellId ? { shellId: state.shellId } : {}),
      };
    },
  };
  return instance;
}

export const terminalKind: TabKind<TerminalState> = {
  id: 'terminal',
  titleKey: 'title',
  stateSchema: terminalStateSchema,
  create: (init) => withRestoreId(terminalStateSchema.parse(init ?? {})),
  restore: (saved) => withRestoreId(terminalStateSchema.parse(saved)),
  render: mountTerminal,
};
