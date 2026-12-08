import { z } from 'zod';

/**
 * Shapes for the IP scanner (M5, packages/netscan). Scans run in main with
 * the OS ping command, TCP connects and a few UDP name queries. No admin
 * rights are needed. Results never leave the machine except through a CSV
 * file the user exports.
 */

/** Tab kind id of the scanner. */
export const SCANNER_TAB_KIND = 'scanner';

/** Most addresses one scan may cover: a /16. */
export const SCAN_MAX_ADDRESSES = 65_536;

/** Most TCP port probes one scan may make: alive hosts times ports. Main stops the port phase there. */
export const SCAN_MAX_PORT_PROBES = 1_048_576;

/** A full port scan (1 to 65535) is refused for targets with more addresses than this. */
export const FULL_SCAN_MAX_ADDRESSES = 16;

const ipv4 = z
  .string()
  .regex(/^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/);
const mac = z.string().regex(/^[0-9a-f]{2}(:[0-9a-f]{2}){5}$/);
const port = z.number().int().min(1).max(65535);

export const scanIdSchema = z.string().min(1).max(128);
export const savedScanIdSchema = z.number().int().positive();

/**
 * What to scan, as the user typed it: "192.168.1.0/24", "10.0.0.5-10.0.0.40",
 * "10.0.0.5-40" or one address, several separated by commas or spaces.
 * IPv4 only. Main parses and expands it; scanner:targets:check reports errors.
 * Multicast (224/4), 0/8, 240/4 and 255.255.255.255 are errors, not scopes.
 */
export const scanTargetTextSchema = z.string().min(1).max(4096);

/** How main classifies the addresses of a target. */
export const targetScopeSchema = z.enum([
  /** Every address is loopback or inside a subnet of one of this machine's interfaces. */
  'local',
  /**
   * Some addresses are private but not on a local subnet, e.g. over a VPN:
   * RFC 1918, 100.64/10 (carrier-grade NAT, also used by VPNs) and 169.254/16.
   */
  'private',
  /** Some addresses are public. Main asks the user in a native dialog before scanning. */
  'public',
]);
export type TargetScope = z.infer<typeof targetScopeSchema>;

export const targetCheckSchema = z.object({
  /** Null when the text parses. Otherwise a message safe to show. */
  error: z.string().max(512).nullable(),
  addressCount: z.number().int().nonnegative(),
  scope: targetScopeSchema,
});
export type TargetCheck = z.infer<typeof targetCheckSchema>;

/** One IPv4 subnet on a local interface, for the target picker. */
export const localSubnetSchema = z.object({
  /** OS interface name, e.g. "en0". */
  interface: z.string().max(128),
  address: ipv4,
  /** e.g. "192.168.1.0/24". Subnets larger than /16 are narrowed to the /16 around address. */
  cidr: z.string().max(32),
  /** True for the interface of the default route, when known. */
  primary: z.boolean(),
});
export type LocalSubnet = z.infer<typeof localSubnetSchema>;

/** Which TCP ports a scan checks on hosts that answer. */
export const portProfileSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('none') }),
  /** The built-in list of common ports (SSH, HTTP, HTTPS, SMB, RDP, printers, ...). */
  z.object({ kind: z.literal('common') }),
  /** e.g. "22, 80, 8000-8100". At most 4096 ports. */
  z.object({ kind: z.literal('custom'), ports: z.string().min(1).max(1024) }),
  /** 1 to 65535. Only for targets of at most FULL_SCAN_MAX_ADDRESSES addresses. Main asks the user first. */
  z.object({ kind: z.literal('full') }),
]);
export type PortProfile = z.infer<typeof portProfileSchema>;

export const scanRequestSchema = z.object({
  target: scanTargetTextSchema,
  ports: portProfileSchema,
  /** Query reverse DNS, mDNS and NetBIOS names. */
  resolveNames: z.boolean(),
});
export type ScanRequest = z.infer<typeof scanRequestSchema>;

export const scanPhaseSchema = z.enum([
  /** Finding hosts with ping and TCP connects. */
  'discovery',
  'names',
  'ports',
  'done',
  'cancelled',
  'error',
]);
export type ScanPhase = z.infer<typeof scanPhaseSchema>;

export const openPortSchema = z.object({
  port,
  /** Well-known service name, e.g. "ssh", or null. */
  service: z.string().max(64).nullable(),
});
export type OpenPort = z.infer<typeof openPortSchema>;

export const scanHostSchema = z.object({
  ip: ipv4,
  /** Answered ping or a TCP connect (including a refused connection). */
  alive: z.boolean(),
  /** Round trip from ping or connect, or null. */
  rttMs: z.number().nonnegative().nullable(),
  /** Lowercase, colon-separated, from the OS neighbor table. Null off the local subnet. */
  mac: mac.nullable(),
  /** From the IEEE list, or null when unknown or the list is not downloaded. */
  vendor: z.string().max(256).nullable(),
  reverseDns: z.string().max(255).nullable(),
  mdnsName: z.string().max(255).nullable(),
  netbiosName: z.string().max(64).nullable(),
  /** Null when the scan did not check ports. Sorted by port. */
  openPorts: z.array(openPortSchema).max(65_535).nullable(),
});
export type ScanHost = z.infer<typeof scanHostSchema>;

/** Progress of a scan. Sent to every window as scanner:progress. */
export const scanStatusSchema = z.object({
  scanId: scanIdSchema,
  request: scanRequestSchema,
  phase: scanPhaseSchema,
  /** Work units done and in total for the current phase. */
  done: z.number().int().nonnegative(),
  total: z.number().int().nonnegative(),
  hostsAlive: z.number().int().nonnegative(),
  /** Epoch ms. */
  startedAt: z.number().int().nonnegative(),
  /**
   * True when the OS refused local network access (macOS Local Network
   * permission): every probe to a local subnet, the gateway included, failed
   * with a permission or no-route error. One silent host never sets it.
   * The tab then explains how to allow it.
   */
  permissionDenied: z.boolean(),
  /** Set when phase is "error": a message safe to show. */
  message: z.string().max(1024).optional(),
});
export type ScanStatus = z.infer<typeof scanStatusSchema>;

/** A scan saved by the user, with its hosts. Only alive hosts are stored. */
export const savedScanSchema = z.object({
  id: savedScanIdSchema,
  name: z.string().min(1).max(128),
  target: scanTargetTextSchema,
  /** Epoch ms when the scan started. */
  startedAt: z.number().int().nonnegative(),
  hosts: z.array(scanHostSchema).max(65_536),
});
export type SavedScan = z.infer<typeof savedScanSchema>;

export const savedScanSummarySchema = savedScanSchema
  .omit({ hosts: true })
  .extend({ hostCount: z.number().int().nonnegative() });
export type SavedScanSummary = z.infer<typeof savedScanSummarySchema>;

/** Host fields compared by a diff. */
export const scanHostFieldSchema = z.enum([
  'mac',
  'vendor',
  'reverseDns',
  'mdnsName',
  'netbiosName',
  'openPorts',
]);
export type ScanHostField = z.infer<typeof scanHostFieldSchema>;

/** What changed from an older scan to a newer one, matched by IP address. */
export const scanDiffSchema = z.object({
  added: z.array(scanHostSchema).max(65_536),
  removed: z.array(scanHostSchema).max(65_536),
  changed: z.array(
    z.object({
      before: scanHostSchema,
      after: scanHostSchema,
      fields: z.array(scanHostFieldSchema).min(1),
    }),
  ),
  unchanged: z.number().int().nonnegative(),
});
export type ScanDiff = z.infer<typeof scanDiffSchema>;

/** Either a saved scan or the hosts of a scan still held in main. */
export const scanSourceSchema = z.union([
  z.object({ savedId: savedScanIdSchema }),
  z.object({ scanId: scanIdSchema }),
]);
export type ScanSource = z.infer<typeof scanSourceSchema>;

/** State of the IEEE vendor list (MA-L) cached in user data. */
export const ouiStatusSchema = z.object({
  /** True once the user agreed to download it from the IEEE website. */
  consented: z.boolean(),
  /** Epoch ms of the cached copy, or null when there is none. */
  downloadedAt: z.number().int().nonnegative().nullable(),
  entries: z.number().int().nonnegative(),
  downloading: z.boolean(),
  /** Message of the last failed download, safe to show. */
  lastError: z.string().max(1024).nullable(),
});
export type OuiStatus = z.infer<typeof ouiStatusSchema>;

export const wakeRequestSchema = z.object({
  mac,
  /**
   * Broadcast address to send to, e.g. "192.168.1.255". Absent means the
   * broadcast address of every local subnet. Main refuses any address that
   * is not the broadcast address of a local subnet.
   */
  broadcast: ipv4.optional(),
});
export type WakeRequest = z.infer<typeof wakeRequestSchema>;
