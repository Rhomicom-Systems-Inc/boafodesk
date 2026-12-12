/**
 * Entry point of the api-host utility process, which sends API client
 * requests and fetches specs through Electron's net module. Main forks it
 * with the `api-client` session partition and talks to it over
 * process.parentPort. Messages: ./shared/api-host-protocol. It never logs
 * URLs, headers or bodies.
 */
import { ApiHostService, openSpoolFile, realClock } from './host/index';
import { netTransport } from './host/net-transport';
import { apiHostRequestSchema, type ApiHostEvent } from './shared/api-host-protocol';

const port = process.parentPort;
const service = new ApiHostService((event: ApiHostEvent) => port.postMessage(event), {
  transport: netTransport,
  openSpool: openSpoolFile,
  clock: realClock,
});

port.on('message', (event: Electron.MessageEvent) => {
  const parsed = apiHostRequestSchema.safeParse(event.data);
  if (!parsed.success) {
    console.error('api-host: ignoring malformed request');
    return;
  }
  if (parsed.data.type === 'shutdown') {
    void service
      .shutdown()
      .catch((error: unknown) =>
        console.error(
          'api-host: shutdown failed:',
          error instanceof Error ? error.name : 'unknown',
        ),
      )
      .finally(() => process.exit(0));
    return;
  }
  service.handle(parsed.data);
});
