import { z } from 'zod';
import { liveSampleSchema, networkKindSchema } from '@boafodesk/contracts';

/**
 * Messages between main and the net-host utility process. net-host reads OS
 * network counters, finds the network in use and detects metered networks.
 * Both sides validate every message with these schemas.
 */

const requestId = z.string().min(1).max(128);

export const hostRequestSchema = z.discriminatedUnion('type', [
  /** Start sending live samples, one per second. Repeated starts are ignored. */
  z.object({ type: z.literal('sample:start') }),
  z.object({ type: z.literal('sample:stop') }),
  /** Find the network in use now. Answered with a "network" event carrying the same id. */
  z.object({ type: z.literal('network:probe'), id: requestId }),
  z.object({ type: z.literal('shutdown') }),
]);
export type HostRequest = z.infer<typeof hostRequestSchema>;

/**
 * The network in use, as the OS reports it. Main hashes gatewayMac with a
 * per-install salt into the network id and never stores the raw values.
 */
export const networkProbeSchema = z.object({
  kind: networkKindSchema,
  /** Interface of the default route, e.g. "en0" or "Wi-Fi". */
  interfaceName: z.string().max(256).nullable(),
  /** Lower-case, colon-separated. Null when the neighbor table has no entry. */
  gatewayMac: z.string().max(64).nullable(),
  gatewayIp: z.string().max(64).nullable(),
  /** Null when the OS does not give it (macOS 14+ without Location Services). */
  ssid: z.string().max(256).nullable(),
  /** True, false, or null when the OS cannot tell. On macOS only a hotspot heuristic. */
  metered: z.boolean().nullable(),
  /** True when the default route goes through a VPN interface. */
  vpn: z.boolean(),
});
export type NetworkProbe = z.infer<typeof networkProbeSchema>;

export const hostEventSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('samples'), samples: z.array(liveSampleSchema) }),
  /** probe is null when there is no default route (offline). */
  z.object({ type: z.literal('network'), id: requestId, probe: networkProbeSchema.nullable() }),
  /** A request failed. id is set when it belongs to a probe. */
  z.object({
    type: z.literal('error'),
    id: requestId.optional(),
    message: z.string().max(2048),
  }),
]);
export type HostEvent = z.infer<typeof hostEventSchema>;
