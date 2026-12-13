import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { accessSync, constants, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { app } from 'electron';
import type { MainModule, MainRegistry, SecretStore } from '@boafodesk/contracts';
import { isFlatpak, registerFlatpakTerminal } from './flatpak';
import { processCwd } from './process-cwd';
import type { HostEvent } from './protocol';
import { PtyHostClient } from './pty-host-client';
import { MAX_SAVED_AGE_MS, RestoreStore, type SavedTerminal } from './restore-store';
import { saveSessions, sessionCwd } from './save-sessions';
import { SessionTable } from './session-table';
import { DEFAULT_SHELL_KEY, RESTORE_SCROLLBACK_KEY, settingDefinitions } from './settings';
import {
  buildShellEnv,
  commandForShell,
  detectShells,
  isWslShellId,
  parseEtcShells,
  resolveShell,
  type ShellCommand,
  type ShellProbe,
} from './shell';

/** How long a session whose window closed waits for another window to attach before it is killed. */
const DETACHED_GRACE_MS = 10_000;

/** The longest folder pty:spawn accepts. */
const MAX_CWD_LENGTH = 4096;

function isExecutable(path: string): boolean {
  try {
    accessSync(path, process.platform === 'win32' ? constants.F_OK : constants.X_OK);
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

function readEtcShells(): string | null {
  try {
    return readFileSync('/etc/shells', 'utf8');
  } catch {
    return null;
  }
}

/** Asks wsl.exe for its distributions. Resolves null when WSL is missing or the call fails. */
function listWsl(): Promise<Uint8Array | null> {
  return new Promise((resolve) => {
    execFile(
      'wsl.exe',
      ['-l', '-q'],
      { encoding: 'buffer', timeout: 5000, windowsHide: true },
      (error, stdout) => resolve(error ? null : stdout),
    );
  });
}

const shellProbe: ShellProbe = { isExecutable, readEtcShells, listWsl };

/** The command for a shell id, falling back to the default shell for "default" or an id this machine lacks. */
function shellCommand(shellId: string, cwd: string | undefined): ShellCommand {
  if (shellId !== 'default') {
    const etcText = process.platform === 'win32' ? null : readEtcShells();
    const command = commandForShell(
      shellId,
      process.platform,
      process.env,
      isExecutable,
      etcText ? parseEtcShells(etcText) : [],
      cwd,
    );
    if (command) return command;
  }
  return resolveShell(process.platform, process.env, isExecutable);
}

/** A setting's value, or the fallback when the settings service is not there or holds another type. */
function readSetting<T>(registry: MainRegistry, key: string, fallback: T): T {
  try {
    const value = registry.service('settings').get<unknown>(key);
    return typeof value === typeof fallback ? (value as T) : fallback;
  } catch {
    return fallback;
  }
}

function secretStore(registry: MainRegistry): SecretStore | null {
  try {
    return registry.service('secrets');
  } catch {
    return null;
  }
}

function registerTerminal(registry: MainRegistry): void {
  // Main validates settings:set with these, so they must match the renderer's.
  for (const setting of settingDefinitions) registry.registerSetting(setting);
  if (isFlatpak(process.env)) {
    registerFlatpakTerminal(registry);
    return;
  }

  const sessions = new SessionTable();
  const restoreStore = new RestoreStore(join(app.getPath('userData'), 'terminals'), () =>
    secretStore(registry),
  );
  restoreStore.purgeOlderThan(MAX_SAVED_AGE_MS).catch((error: unknown) => {
    console.error('[terminal] Could not delete old saved terminals:', error);
  });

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
    let saved: SavedTerminal | null = null;
    if (request.restoreId) {
      try {
        saved = await restoreStore.take(request.restoreId);
      } catch (error) {
        console.error('[terminal] Could not read saved terminal:', error);
      }
    }
    const shellId = request.shellId ?? readSetting(registry, DEFAULT_SHELL_KEY, 'default');
    const wanted = [saved?.cwd, request.cwd].filter(
      (path): path is string => typeof path === 'string' && path.length > 0,
    );
    // A WSL shell starts in a folder inside its distribution, which main cannot check.
    const wsl = process.platform === 'win32' && isWslShellId(shellId);
    const folder = wsl ? wanted[0] : wanted.find(isDirectory);
    const command = shellCommand(shellId, wsl ? folder : undefined);
    const cwd = wsl ? homedir() : (folder ?? homedir());
    // A WSL shell without a folder starts in its own home, so record no Windows folder for it.
    sessions.add(id, sender.windowId, request.restoreId ?? null, folder ?? (wsl ? '' : cwd));
    try {
      const pid = await host.spawn({
        type: 'spawn',
        id,
        file: command.file,
        args: [...command.args],
        cwd,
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
    const restored =
      saved && readSetting(registry, RESTORE_SCROLLBACK_KEY, true)
        ? { scrollback: saved.scrollback, cwd: folder ?? cwd }
        : null;
    return { sessionId: id, restored };
  });

  registry.handle('pty:shells', async () => {
    const shells = await detectShells(process.platform, process.env, shellProbe);
    return shells.map(({ id, name }) => ({ id, name }));
  });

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

  registry.handle('pty:foreground', (request, sender) => {
    requireAttached(request.sessionId, sender.windowId);
    return host.foreground(request.sessionId);
  });

  registry.handle('pty:cwd', async (request, sender) => {
    requireAttached(request.sessionId, sender.windowId);
    const record = sessions.get(request.sessionId);
    if (!record) throw new Error('Unknown terminal session');
    const cwd = await sessionCwd(record, (pid) => processCwd(pid, process.platform));
    return { cwd: cwd && cwd.length <= MAX_CWD_LENGTH ? cwd : null };
  });

  registry.handle('pty:kill', async (request, sender) => {
    requireAttached(request.sessionId, sender.windowId);
    const restoreId = sessions.get(request.sessionId)?.restoreId;
    if (host.running) {
      host.send({ type: 'kill', id: request.sessionId });
    } else {
      sessions.remove(request.sessionId);
    }
    // The user closed the tab, so its saved folder and scrollback are not wanted.
    if (restoreId) {
      try {
        await restoreStore.remove(restoreId);
      } catch (error) {
        console.error('[terminal] Could not delete saved terminal:', error);
      }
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

  registry.onShutdown(async () => {
    try {
      const store = secretStore(registry);
      if (store?.available() && readSetting(registry, RESTORE_SCROLLBACK_KEY, true)) {
        const result = await saveSessions(sessions.list(), restoreStore, (pid) =>
          processCwd(pid, process.platform),
        );
        for (const error of result.failed) {
          console.error('[terminal] Could not save a terminal for restore:', error);
        }
      }
    } finally {
      host.stop();
    }
  });
  host.start();
}

export const mainModule: MainModule = {
  id: 'terminal',
  register: registerTerminal,
};
