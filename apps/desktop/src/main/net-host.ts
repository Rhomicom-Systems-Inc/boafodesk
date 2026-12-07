/**
 * Entry point of the net-host utility process: live throughput from OS
 * counters, network probes and metered detection (packages/speed). The IP
 * scanner joins it in M5. Main starts it with utilityProcess.fork and talks to
 * it over process.parentPort.
 */
import { hostRequestSchema, NetHostService, type HostEvent } from '@kentedesk/speed/host';

const port = process.parentPort;
const service = new NetHostService((event: HostEvent) => port.postMessage(event));

port.on('message', (event: Electron.MessageEvent) => {
  const parsed = hostRequestSchema.safeParse(event.data);
  if (!parsed.success) {
    console.error('net-host: ignoring malformed request');
    return;
  }
  if (parsed.data.type === 'shutdown') {
    void service
      .shutdown()
      .catch((error: unknown) =>
        console.error('net-host: shutdown failed:', error instanceof Error ? error.message : error),
      )
      .finally(() => process.exit(0));
    return;
  }
  try {
    service.handle(parsed.data);
  } catch (error) {
    console.error('net-host: request failed:', error instanceof Error ? error.message : error);
  }
});
