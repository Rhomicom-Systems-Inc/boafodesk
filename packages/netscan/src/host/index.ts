import { runCommand } from '../shared/command';
import { createReverseDns, mdnsName, netbiosName } from './names';
import { readNeighbors } from './neighbors';
import { createPinger, type Pinger } from './ping';
import type { ScanProbes } from './scan-job';
import { tcpConnect } from './tcp';

export { hostEventSchema, hostRequestSchema, type HostEvent, type HostRequest } from './protocol';
export { ScanHostService } from './service';
export { realToolProbes, ToolService } from './tools/tool-service';
export type { ToolHostEvent } from './protocol';

let pinger: Promise<Pinger | null> | null = null;

/** The real probes. The OS ping is looked up once per process. */
export function realProbes(): Promise<ScanProbes> {
  pinger ??= createPinger(runCommand);
  return pinger.then((ping): ScanProbes => ({
    ping,
    connect: tcpConnect,
    reverseDns: createReverseDns,
    mdns: mdnsName,
    netbios: netbiosName,
    neighbors: () => readNeighbors({ run: runCommand }),
  }));
}
