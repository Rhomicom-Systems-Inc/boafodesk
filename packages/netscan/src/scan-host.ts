/**
 * Entry point of the scan-host utility process. Main starts one instance for
 * scans and another for the network tools, so a crash in one never ends the
 * other's work. Each runs the probes off the main process, is started with
 * utilityProcess.fork and stopped when idle, and talks to main over
 * process.parentPort.
 */
import {
  hostRequestSchema,
  realProbes,
  realToolProbes,
  ScanHostService,
  ToolService,
  type HostEvent,
  type ToolHostEvent,
} from './host/index';

const port = process.parentPort;
const service = new ScanHostService((event: HostEvent) => port.postMessage(event), realProbes);
const tools = new ToolService((event: ToolHostEvent) => port.postMessage(event), realToolProbes());

port.on('message', (event: Electron.MessageEvent) => {
  const parsed = hostRequestSchema.safeParse(event.data);
  if (!parsed.success) {
    console.error('scan-host: ignoring malformed request');
    return;
  }
  const request = parsed.data;
  if (request.type === 'shutdown') {
    tools.shutdown();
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
    if (request.type === 'tool:start' || request.type === 'tool:cancel') tools.handle(request);
    else service.handle(request);
  } catch (error) {
    console.error('scan-host: request failed:', error instanceof Error ? error.message : error);
  }
});
