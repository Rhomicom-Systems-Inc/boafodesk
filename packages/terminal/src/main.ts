import { randomUUID } from 'node:crypto';
import { accessSync, constants, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { app } from 'electron';
import type { MainModule, MainRegistry } from '@kentedesk/contracts';
import type { HostEvent } from './protocol';
import { PtyHostClient } from './pty-host-client';
import { SessionTable } from './session-table';
import { buildShellEnv, resolveShell } from './shell';

/** How long a session whose window closed waits for another window to attach before it is killed. */
const DETACHED_GRACE_MS = 10_000;

function isExecutable(path: string): boolean {
  try {
    accessSync(path, process.platform === 'win32' ? constants.F_OK : constants.X_OK);
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

function resolveCwd(requested: string | undefined): string {
  if (requested) {
    try {
      if (statSync(requested).isDirectory()) return requested;
    } catch {
      // The requested folder no longer exists; fall back to the home folder.
    }
  }
  return homedir();
}

function registerTerminal(registry: MainRegistry): void {
  const sessions = new SessionTable();

  const onEvent = (event: HostEvent): void => {
    if (event.type === 'data') {
      const windowId = sessions.append(event.id, event.data);
      if (windowId !== null) {
        registry.send(windowId, 'pty:data', { sessionId: event.id, data: event.data });
      }
      return;
    }
    if (event.type === 'exit') {
      const record = sessions.remove(event.id);
      if (record && record.windowId !== null) {
        registry.send(record.windowId, 'pty:exit', {
          sessionId: event.id,
          exitCode: event.exitCode,
          ...(event.signal !== undefined ? { signal: event.signal } : {}),
        });
      }
    }
  };

  const onCrash = (): void => {
    for (const record of sessions.clear()) {
      if (record.windowId !== null) {
        registry.send(record.windowId, 'pty:exit', { sessionId: record.id, exitCode: -1 });
      }
    }
  };

  const host = new PtyHostClient(join(__dirname, 'pty-host.js'), onEvent, onCrash);

  const requireAttached = (sessionId: string, windowId: number): void => {
    if (!sessions.has(sessionId)) throw new Error('Unknown terminal session');
    if (!sessions.isAttachedTo(sessionId, windowId)) {
      throw new Error('Terminal session is attached to another window');
    }
  };

  registry.handle('pty:spawn', async (request, sender) => {
    const id = randomUUID();
    const shell = resolveShell(process.platform, process.env, isExecutable);
    sessions.add(id, sender.windowId);
    try {
      const pid = await host.spawn({
        type: 'spawn',
        id,
        file: shell.file,
        args: [...shell.args],
        cwd: resolveCwd(request.cwd),
        cols: request.cols,
        rows: request.rows,
        env: buildShellEnv(process.env),
      });
      const record = sessions.get(id);
      if (record) record.pid = pid;
    } catch (error) {
      sessions.remove(id);
      throw error;
    }
    return { sessionId: id, restored: null };
  });

  registry.handle('pty:shells', () => [{ id: 'default', name: 'Default shell' }]);

  registry.handle('pty:attach', (request, sender) => {
    const scrollback = sessions.attach(request.sessionId, sender.windowId);
    return scrollback === null ? null : { scrollback };
  });

  registry.handle('pty:write', (request, sender) => {
    requireAttached(request.sessionId, sender.windowId);
    host.send({ type: 'write', id: request.sessionId, data: request.data });
  });

  registry.handle('pty:resize', (request, sender) => {
    requireAttached(request.sessionId, sender.windowId);
    host.send({ type: 'resize', id: request.sessionId, cols: request.cols, rows: request.rows });
  });

  registry.handle('pty:kill', (request, sender) => {
    requireAttached(request.sessionId, sender.windowId);
    if (host.running) {
      host.send({ type: 'kill', id: request.sessionId });
    } else {
      sessions.remove(request.sessionId);
    }
  });

  // A tab moving between windows attaches from the target window. If the
  // source window closes first, its sessions wait a short time for that.
  app.on('browser-window-created', (_event, win) => {
    const windowId = win.id;
    win.once('closed', () => {
      const detached = sessions.detachWindow(windowId);
      if (detached.length === 0) return;
      setTimeout(() => {
        for (const id of detached) {
          const record = sessions.get(id);
          if (record && record.windowId === null) host.send({ type: 'kill', id });
        }
      }, DETACHED_GRACE_MS).unref();
    });
  });

  registry.onShutdown(() => host.stop());
  host.start();
}

export const mainModule: MainModule = {
  id: 'terminal',
  register: registerTerminal,
};
