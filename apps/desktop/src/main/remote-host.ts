/**
 * Entry point of the remote-host utility process: ssh2 connections, port
 * forwards, SFTP, FTP, the transfer queue and the VNC bridge. Main starts it with
 * utilityProcess.fork and talks to it over process.parentPort. SSH work is in
 * packages/ssh (RemoteHostService); the transfer engine from packages/transfer
 * runs beside it as an extension, so neither package imports the other here.
 */
import { hostRequestSchema, RemoteHostService, type HostEvent } from '@boafodesk/ssh/host';
import { createTransferEngine } from '@boafodesk/transfer/engine';
import { createVncBridge } from '@boafodesk/vnc/host';

const port = process.parentPort;

const service = new RemoteHostService(
  (event: HostEvent) => port.postMessage(event),
  createTransferEngine,
  createVncBridge,
);

port.on('message', (event: Electron.MessageEvent) => {
  const parsed = hostRequestSchema.safeParse(event.data);
  if (!parsed.success) {
    console.error('remote-host: ignoring malformed request');
    return;
  }
  if (parsed.data.type === 'shutdown') {
    // Let the disconnect messages go out before the process ends.
    void service
      .shutdown()
      .catch((error: unknown) =>
        console.error(
          'remote-host: shutdown failed:',
          error instanceof Error ? error.message : error,
        ),
      )
      .finally(() => setTimeout(() => process.exit(0), 200));
    return;
  }
  try {
    service.handle(parsed.data, event.ports);
  } catch (error) {
    console.error('remote-host: request failed:', error instanceof Error ? error.message : error);
  }
});
