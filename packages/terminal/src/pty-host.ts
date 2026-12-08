/**
 * Entry point of the pty-host utility process. It owns every node-pty
 * session so a hung or crashing shell cannot take main down with it. Main
 * starts it with utilityProcess.fork and talks to it over process.parentPort.
 */
import { spawn, type IPty } from 'node-pty';
import { foregroundOf } from './foreground';
import { isHostRequest, type HostEvent, type HostRequest } from './protocol';

const sessions = new Map<string, IPty>();
/** The program each session started, to tell the shell from what runs in it. */
const shellFiles = new Map<string, string>();
const port = process.parentPort;

function emit(event: HostEvent): void {
  port.postMessage(event);
}

function handle(request: HostRequest): void {
  switch (request.type) {
    case 'spawn': {
      if (sessions.has(request.id)) {
        emit({ type: 'spawnError', id: request.id, message: 'Duplicate session id' });
        return;
      }
      let pty: IPty;
      try {
        pty = spawn(request.file, request.args, {
          name: 'xterm-256color',
          cols: request.cols,
          rows: request.rows,
          cwd: request.cwd,
          env: request.env,
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        emit({ type: 'spawnError', id: request.id, message });
        return;
      }
      sessions.set(request.id, pty);
      shellFiles.set(request.id, request.file);
      pty.onData((data) => emit({ type: 'data', id: request.id, data }));
      pty.onExit(({ exitCode, signal }) => {
        sessions.delete(request.id);
        shellFiles.delete(request.id);
        emit({
          type: 'exit',
          id: request.id,
          exitCode,
          ...(signal ? { signal } : {}),
        });
      });
      emit({ type: 'spawned', id: request.id, pid: pty.pid });
      return;
    }
    case 'write':
      sessions.get(request.id)?.write(request.data);
      return;
    case 'resize':
      sessions.get(request.id)?.resize(request.cols, request.rows);
      return;
    case 'kill':
      sessions.get(request.id)?.kill();
      return;
    case 'foreground': {
      const pty = sessions.get(request.id);
      const answer = pty
        ? foregroundOf(pty.process, shellFiles.get(request.id) ?? '', process.platform)
        : { busy: false, name: null };
      emit({ type: 'foreground', id: request.id, requestId: request.requestId, ...answer });
      return;
    }
    case 'shutdown':
      for (const pty of sessions.values()) pty.kill();
      sessions.clear();
      shellFiles.clear();
      process.exit(0);
      return;
  }
}

port.on('message', (event: Electron.MessageEvent) => {
  if (!isHostRequest(event.data)) {
    console.error('pty-host: ignoring malformed request');
    return;
  }
  try {
    handle(event.data);
  } catch (error) {
    console.error('pty-host: request failed:', error);
  }
});
