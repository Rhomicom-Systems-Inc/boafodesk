import { z } from 'zod';
import {
  addressFamilySchema,
  dnsNameSchema,
  dnsRecordTypeSchema,
  hostNameSchema,
  ipAddressSchema,
  NET_TOOLS_MAX_PORTS,
  netTargetSchema,
  netToolEventSchema,
  netToolRunIdSchema,
  PING_MAX_COUNT,
  SCAN_MAX_ADDRESSES,
  scanIdSchema,
} from '@boafodesk/contracts';

/**
 * Messages between main and the scan-host utility process. Main parses the
 * target and the port profile and enforces every limit; scan-host runs the
 * probes and reports what it found. Both sides validate every message.
 */

const address = z.number().int().min(0).max(0xffffffff);
const port = z.number().int().min(1).max(65535);

export const subnetWireSchema = z.object({
  network: address,
  prefix: z.number().int().min(0).max(32),
});

export const scanJobSchema = z.object({
  /** Addresses to probe, as numbers, already checked by main. */
  addresses: z.array(address).min(1).max(SCAN_MAX_ADDRESSES),
  /** TCP ports to check on alive hosts. Empty for no port scan. */
  ports: z.array(port).max(65535),
  resolveNames: z.boolean(),
  maxConcurrency: z.number().int().min(1).max(256),
  maxRatePerSecond: z.number().int().min(1).max(1000),
  /** The port phase stops after this many probes. */
  maxPortProbes: z.number().int().min(0),
  /** Subnets of this machine's non-loopback interfaces. Decides MAC lookups, mDNS and permissionDenied. */
  linkSubnets: z.array(subnetWireSchema).max(256),
  /** Default gateway, probed too when the target touches a local subnet. */
  gateway: address.nullable(),
});
export type ScanJob = z.infer<typeof scanJobSchema>;

export const scanRequestMessageSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('scan:start'), scanId: scanIdSchema, job: scanJobSchema }),
  z.object({ type: z.literal('scan:cancel'), scanId: scanIdSchema }),
  z.object({ type: z.literal('shutdown') }),
]);

/** What scan-host found about one host. Main adds the vendor and service names. */
export const foundHostSchema = z.object({
  ip: address,
  rttMs: z.number().nonnegative().max(600_000).nullable(),
  mac: z
    .string()
    .regex(/^[0-9a-f]{2}(:[0-9a-f]{2}){5}$/)
    .nullable(),
  reverseDns: z.string().max(255).nullable(),
  mdnsName: z.string().max(255).nullable(),
  netbiosName: z.string().max(64).nullable(),
  /** Null when ports were not checked. */
  openPorts: z.array(port).max(65535).nullable(),
});
export type FoundHost = z.infer<typeof foundHostSchema>;

export const runningPhaseSchema = z.enum(['discovery', 'names', 'ports']);
export type RunningPhase = z.infer<typeof runningPhaseSchema>;

const count = z.number().int().nonnegative();

export const hostEventSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('progress'),
    scanId: scanIdSchema,
    phase: runningPhaseSchema,
    done: count,
    total: count,
    permissionDenied: z.boolean(),
  }),
  /** Alive hosts found or updated since the last event. */
  z.object({
    type: z.literal('hosts'),
    scanId: scanIdSchema,
    hosts: z.array(foundHostSchema).max(SCAN_MAX_ADDRESSES),
  }),
  z.object({
    type: z.literal('finished'),
    scanId: scanIdSchema,
    outcome: z.enum(['done', 'cancelled', 'error']),
    message: z.string().max(1024).optional(),
  }),
  /** A request could not be handled. */
  z.object({ type: z.literal('error'), message: z.string().max(1024) }),
]);
export type HostEvent = z.infer<typeof hostEventSchema>;

// ---- Network tools (M5.11) ----

/**
 * A tool job as main hands it to scan-host: the renderer's job after main
 * checked it, with the port list already parsed. Main runs tools in a
 * scan-host instance of their own, never the one running a scan.
 */
export const hostToolJobSchema = z.discriminatedUnion('tool', [
  z.object({
    tool: z.literal('ping'),
    target: netTargetSchema,
    family: addressFamilySchema,
    count: z.number().int().min(1).max(PING_MAX_COUNT).nullable(),
  }),
  z.object({ tool: z.literal('traceroute'), target: netTargetSchema, family: addressFamilySchema }),
  z.object({
    tool: z.literal('dns'),
    name: dnsNameSchema,
    type: dnsRecordTypeSchema,
    server: ipAddressSchema.nullable(),
  }),
  z.object({
    tool: z.literal('ports'),
    target: netTargetSchema,
    family: addressFamilySchema,
    ports: z.array(port).min(1).max(NET_TOOLS_MAX_PORTS),
  }),
  z.object({
    tool: z.literal('tls'),
    target: netTargetSchema,
    family: addressFamilySchema,
    port,
    serverName: hostNameSchema.nullable(),
  }),
]);
export type HostToolJob = z.infer<typeof hostToolJobSchema>;

export const toolRequestSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('tool:start'), runId: netToolRunIdSchema, job: hostToolJobSchema }),
  z.object({ type: z.literal('tool:cancel'), runId: netToolRunIdSchema }),
]);
export type ToolRequest = z.infer<typeof toolRequestSchema>;

export const toolHostEventSchema = z.object({
  type: z.literal('tool:event'),
  runId: netToolRunIdSchema,
  event: netToolEventSchema,
});
export type ToolHostEvent = z.infer<typeof toolHostEventSchema>;

/** Every message main sends to scan-host. */
export const hostRequestSchema = z.union([scanRequestMessageSchema, toolRequestSchema]);
export type HostRequest = z.infer<typeof hostRequestSchema>;
export type ScanRequestMessage = z.infer<typeof scanRequestMessageSchema>;
