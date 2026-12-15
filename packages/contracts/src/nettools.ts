import { z } from 'zod';

/**
 * Shapes for the network tools tab (M5.11, packages/netscan): ping,
 * traceroute, DNS lookup, TCP port check and TLS certificate details. The
 * probes run in a scan-host utility process of their own. The subnet
 * calculator is plain code in the renderer and has no channel.
 *
 * Everything a tool reports from the network (names, records, certificate
 * fields) is untrusted text: scan-host removes control characters and caps
 * its length before it leaves the process, and the tab shows it as text.
 */

/** Tab kind id of the network tools tab. */
export const NET_TOOLS_TAB_KIND = 'net-tools';

/** Most ports one port check may name. */
export const NET_TOOLS_MAX_PORTS = 100;
/** Most hops a traceroute follows. */
export const TRACEROUTE_MAX_HOPS = 30;
/** Most echoes a counted ping sends. Without a count it runs until stopped. */
export const PING_MAX_COUNT = 1000;
/** Most tool runs at once in the whole app. */
export const NET_TOOLS_MAX_RUNS = 8;

/** A DNS label of letters, digits and hyphens, not starting or ending with a hyphen. */
const LABEL = '(?!-)[A-Za-z0-9-]{1,63}(?<!-)';

/**
 * A host name: labels of letters, digits and hyphens, at most 253 characters,
 * with an optional final dot. The last label may not be all digits, so "1.2.3"
 * is not handed to the OS resolver, which would read it as an address.
 */
export const hostNameSchema = z
  .string()
  .max(254)
  .regex(new RegExp(`^${LABEL}(\\.${LABEL})*\\.?$`))
  .refine((name) => name.replace(/\.$/, '').length <= 253, 'Name is too long')
  .refine((name) => !/(^|\.)\d+\.?$/.test(name), 'Not a host name');

/** IPv4 or IPv6 address text, without brackets or a zone. */
export const ipAddressSchema = z.union([z.ipv4(), z.ipv6()]);

/** Where a tool connects: an address or a host name that scan-host resolves. */
export const netTargetSchema = z.union([ipAddressSchema, hostNameSchema]);

/** Which address family to use when a host name has both. */
export const addressFamilySchema = z.enum(['auto', '4', '6']);
export type AddressFamily = z.infer<typeof addressFamilySchema>;

/** A name to look up in DNS. Underscores are allowed, for SRV names such as _sip._tcp.example.com. */
export const dnsNameSchema = z.union([
  ipAddressSchema,
  z
    .string()
    .max(254)
    .regex(/^(?!-)[A-Za-z0-9_-]{1,63}(?<!-)(\.(?!-)[A-Za-z0-9_-]{1,63}(?<!-))*\.?$/)
    .refine((name) => name.replace(/\.$/, '').length <= 253, 'Name is too long'),
]);

export const DNS_RECORD_TYPES = [
  'A',
  'AAAA',
  'CNAME',
  'MX',
  'NS',
  'TXT',
  'SOA',
  'SRV',
  'CAA',
  'PTR',
] as const;
export const dnsRecordTypeSchema = z.enum(DNS_RECORD_TYPES);
export type DnsRecordType = z.infer<typeof dnsRecordTypeSchema>;

/** Renderer-made id of one tool run, so events can never arrive before the tab knows it. */
export const netToolRunIdSchema = z.string().regex(/^[A-Za-z0-9-]{8,64}$/);

const port = z.number().int().min(1).max(65535);

export const netToolJobSchema = z.discriminatedUnion('tool', [
  z.object({
    tool: z.literal('ping'),
    target: netTargetSchema,
    family: addressFamilySchema,
    /** Echoes to send, or null to run until stopped. */
    count: z.number().int().min(1).max(PING_MAX_COUNT).nullable(),
  }),
  z.object({ tool: z.literal('traceroute'), target: netTargetSchema, family: addressFamilySchema }),
  z.object({
    tool: z.literal('dns'),
    name: dnsNameSchema,
    type: dnsRecordTypeSchema,
    /** Server to ask, or null for the first system server. */
    server: ipAddressSchema.nullable(),
  }),
  z.object({
    tool: z.literal('ports'),
    target: netTargetSchema,
    family: addressFamilySchema,
    /** For example "22, 80, 8000-8010". Main parses it; at most NET_TOOLS_MAX_PORTS ports. */
    ports: z.string().min(1).max(1024),
  }),
  z.object({
    tool: z.literal('tls'),
    target: netTargetSchema,
    family: addressFamilySchema,
    port,
    /** Name to send as SNI and check the certificate against when the target is an address. */
    serverName: hostNameSchema.nullable(),
  }),
]);
export type NetToolJob = z.infer<typeof netToolJobSchema>;
export type NetToolName = NetToolJob['tool'];

export const netToolsCapabilitiesSchema = z.object({
  /** False when no OS ping was found. */
  ping: z.boolean(),
  /**
   * "missing" shows the install hint. "hidden" is the Flatpak build when the
   * sandbox cannot run traceroute: the page is not offered at all.
   */
  traceroute: z.enum(['available', 'missing', 'hidden']),
});
export type NetToolsCapabilities = z.infer<typeof netToolsCapabilitiesSchema>;

const text = (max: number) => z.string().max(max);
const ms = z.number().nonnegative().max(600_000);

export const tracerouteHopSchema = z.object({
  hop: z.number().int().min(1).max(TRACEROUTE_MAX_HOPS),
  /** Addresses that answered at this hop, in order. Empty when every probe was lost. */
  addresses: z.array(ipAddressSchema).max(9),
  /** One entry per probe. Null for a lost probe. */
  rttMs: z.array(ms.nullable()).max(9),
});
export type TracerouteHop = z.infer<typeof tracerouteHopSchema>;

export const dnsResultSchema = z.object({
  /** The server that was asked. */
  server: text(64),
  /** The name that was asked for: the arpa name for a PTR lookup of an address. */
  name: text(260),
  elapsedMs: ms,
  status: z.enum(['ok', 'nodata', 'notfound', 'timeout', 'refused', 'servfail', 'error']),
  /** One line per record, e.g. "10 mail.example.com" for MX. */
  records: z.array(text(2048)).max(500),
});
export type DnsResult = z.infer<typeof dnsResultSchema>;

export const portCheckResultSchema = z.object({
  port,
  state: z.enum(['open', 'closed', 'timeout', 'error']),
  /** Connect time for open and closed. */
  ms: ms.nullable(),
  /** OS error code for "error", e.g. EHOSTUNREACH. */
  code: z
    .string()
    .regex(/^[A-Z0-9_]{1,32}$/)
    .nullable(),
});
export type PortCheckResult = z.infer<typeof portCheckResultSchema>;

export const tlsCertificateSchema = z.object({
  subject: text(1024),
  issuer: text(1024),
  /** Subject alternative names, e.g. "DNS:example.com". */
  altNames: z.array(text(256)).max(100),
  /** ISO 8601. */
  validFrom: text(40),
  validTo: text(40),
  serialNumber: text(128),
  /** SHA-256, colon-separated hex. */
  fingerprint256: text(128),
});
export type TlsCertificate = z.infer<typeof tlsCertificateSchema>;

export const tlsResultSchema = z.object({
  /** Name sent as SNI, or null when none was sent. */
  serverName: hostNameSchema.nullable(),
  protocol: text(32).nullable(),
  cipher: text(128).nullable(),
  /** Leaf first, then each issuer the server sent or the trust store supplied. */
  chain: z.array(tlsCertificateSchema).min(1).max(10),
  /** True when the chain leads to a root in the trust store and every certificate is in date. */
  trusted: z.boolean(),
  /** OpenSSL's reason when not trusted, e.g. CERT_HAS_EXPIRED. */
  trustError: z
    .string()
    .regex(/^[A-Z0-9_]{1,64}$/)
    .nullable(),
  /** True when the leaf is valid for the name (or the address when no name was sent). */
  nameMatches: z.boolean(),
  /** Whole days until the leaf expires, negative once expired. */
  daysToExpiry: z.number().int(),
  expired: z.boolean(),
});
export type TlsResult = z.infer<typeof tlsResultSchema>;

/** What one run reports, in order. "finished" is always the last event of a run. */
export const netToolEventSchema = z.discriminatedUnion('type', [
  /** The address a host name resolved to, or the address itself. */
  z.object({ type: z.literal('resolved'), address: ipAddressSchema }),
  /** One echo. rttMs is null when it got no reply. */
  z.object({
    type: z.literal('ping'),
    seq: z.number().int().min(1),
    rttMs: ms.nullable(),
  }),
  z.object({ type: z.literal('hop'), hop: tracerouteHopSchema }),
  /** A reverse DNS name for an address seen in a trace. */
  z.object({ type: z.literal('name'), address: ipAddressSchema, name: text(255) }),
  z.object({ type: z.literal('dns'), result: dnsResultSchema }),
  z.object({ type: z.literal('port'), result: portCheckResultSchema }),
  z.object({ type: z.literal('tls'), result: tlsResultSchema }),
  z.object({
    type: z.literal('finished'),
    outcome: z.enum(['done', 'cancelled', 'error']),
    /** Set with "error": a message safe to show. */
    message: text(1024).optional(),
  }),
]);
export type NetToolEvent = z.infer<typeof netToolEventSchema>;
