/**
 * Entry point of the remote-host utility process: ssh2 connections, port
 * forwards and SFTP. Main starts it with utilityProcess.fork and talks to it
 * over process.parentPort. The work itself is in RemoteHostService.
 */
import { hostRequestSchema, type HostEvent } from './protocol';
import { RemoteHostService } from './service';

const port = process.parentPort;

const service = new RemoteHostService((event: HostEvent) => port.postMessage(event));

port.on('message', (event: Electron.MessageEvent) => {
  const parsed = hostRequestSchema.safeParse(event.data);
  if (!parsed.success) {
    console.error('remote-host: ignoring malformed request');
    return;
  }
  if (parsed.data.type === 'shutdown') {
    service.shutdown();
    // Let the disconnect messages go out before the process ends.
    setTimeout(() => process.exit(0), 200);
    return;
  }
  try {
    service.handle(parsed.data);
  } catch (error) {
    console.error('remote-host: request failed:', error instanceof Error ? error.message : error);
  }
});
