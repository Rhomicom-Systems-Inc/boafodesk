import type { HostEvent, HostRequest } from './protocol';

/** Runs inside net-host: live counters, network probes and metered detection. */
export class NetHostService {
  constructor(private readonly emit: (event: HostEvent) => void) {}

  handle(request: Exclude<HostRequest, { type: 'shutdown' }>): void {
    if (request.type === 'network:probe') {
      this.emit({ type: 'error', id: request.id, message: 'Not implemented yet' });
    }
  }

  async shutdown(): Promise<void> {}
}
