import type { SpeedNetwork } from '@kentedesk/contracts';
import type { NetworkProbe } from '../host/protocol';
import { networkId } from './network-id';
import { UNKNOWN_NETWORK_ID, type SpeedStore } from './store';

/** The network in use after a probe. null: offline. undefined: the probe failed. */
export type ProbeOutcome = { readonly network: SpeedNetwork } | null | undefined;

export interface NetworkTrackerDeps {
  readonly store: () => SpeedStore;
  readonly probe: () => Promise<NetworkProbe | null>;
  readonly now: () => number;
  readonly onChange: () => void;
}

/**
 * Probes the network in use and records it. Probes that overlap share one
 * request to net-host. Only the hashed id and the SSID are stored.
 */
export class NetworkTracker {
  private current: string | null = null;
  private inFlight: Promise<ProbeOutcome> | null = null;

  constructor(private readonly deps: NetworkTrackerDeps) {}

  get currentId(): string | null {
    return this.current;
  }

  refresh(): Promise<ProbeOutcome> {
    if (!this.inFlight) {
      this.inFlight = this.run().finally(() => {
        this.inFlight = null;
      });
    }
    return this.inFlight;
  }

  private async run(): Promise<ProbeOutcome> {
    let probe: NetworkProbe | null;
    try {
      probe = await this.deps.probe();
    } catch (error) {
      console.error('speed: network probe failed:', error instanceof Error ? error.message : error);
      return undefined;
    }
    const store = this.deps.store();
    if (!probe) {
      this.setCurrent(null, false);
      return null;
    }
    const id = networkId(store.salt(), probe.kind, probe.gatewayMac);
    const unknown = id === UNKNOWN_NETWORK_ID;
    const changed = store.seeNetwork({
      id,
      kind: unknown ? 'unknown' : probe.kind,
      ssid: unknown ? null : probe.ssid,
      detectedMetered: probe.metered,
      at: this.deps.now(),
    });
    this.setCurrent(id, changed);
    const network = store.network(id);
    return network ? { network } : undefined;
  }

  private setCurrent(id: string | null, changed: boolean): void {
    const moved = this.current !== id;
    this.current = id;
    if (moved || changed) this.deps.onChange();
  }
}

/** Mode "yes", or "auto" with detection saying metered. */
export const isMetered = (network: SpeedNetwork): boolean =>
  network.metered === 'yes' || (network.metered === 'auto' && network.detectedMetered === true);
