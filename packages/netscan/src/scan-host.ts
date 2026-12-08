/**
 * Entry point of the scan-host utility process, which runs the probes of a
 * scan (ping, TCP connects, name queries) off the main process. Main starts
 * it with utilityProcess.fork when a scan starts and stops it when idle. It
 * talks to main over process.parentPort.
 */
import { hostRequestSchema, realProbes, ScanHostService, type HostEvent } from './host/index';

const port = process.parentPort;
const service = new ScanHostService((event: HostEvent) => port.postMessage(event), realProbes);

port.on('message', (event: Electron.MessageEvent) => {
  const parsed = hostRequestSchema.safeParse(event.data);
  if (!parsed.success) {
    console.error('scan-host: ignoring malformed request');
    return;
  }
  if (parsed.data.type === 'shutdown') {
    void service
      .shutdown()
      .catch((error: unknown) =>
        console.error(
          'scan-host: shutdown failed:',
          error instanceof Error ? error.message : error,
        ),
      )
      .finally(() => process.exit(0));
    return;
  }
  try {
    service.handle(parsed.data);
  } catch (error) {
    console.error('scan-host: request failed:', error instanceof Error ? error.message : error);
  }
});
