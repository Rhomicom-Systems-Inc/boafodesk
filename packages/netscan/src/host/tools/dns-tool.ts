import { promises as dns } from 'node:dns';
import type { DnsRecordType, DnsResult } from '@boafodesk/contracts';
import { formatIpv4, parseIpv4 } from '../../shared/ipv4';
import { canonicalAddress, parseIpv6 } from '../../shared/ipv6';
import { cleanText } from '../../shared/text';

/** One query waits at most this long, with no retry. */
export const DNS_TIMEOUT_MS = 5_000;
/** Most records listed for one query. */
const MAX_RECORDS = 500;

/** The arpa name of an address, for a PTR lookup. */
export function arpaName(address: string): string | null {
  const v4 = parseIpv4(address);
  if (v4 !== null) return `${formatIpv4(v4).split('.').reverse().join('.')}.in-addr.arpa`;
  const v6 = parseIpv6(address);
  if (v6 === null) return null;
  return `${v6.toString(16).padStart(32, '0').split('').reverse().join('.')}.ip6.arpa`;
}

/** The part of dns.promises.Resolver the lookup uses. Faked in tests. */
export interface DnsResolverLike {
  setServers(servers: string[]): void;
  getServers(): string[];
  cancel(): void;
  resolve4(name: string, options: { ttl: true }): Promise<{ address: string; ttl: number }[]>;
  resolve6(name: string, options: { ttl: true }): Promise<{ address: string; ttl: number }[]>;
  resolveCname(name: string): Promise<string[]>;
  resolveMx(name: string): Promise<{ priority: number; exchange: string }[]>;
  resolveNs(name: string): Promise<string[]>;
  resolveTxt(name: string): Promise<string[][]>;
  resolveSoa(name: string): Promise<{
    nsname: string;
    hostmaster: string;
    serial: number;
    refresh: number;
    retry: number;
    expire: number;
    minttl: number;
  }>;
  resolveSrv(
    name: string,
  ): Promise<{ priority: number; weight: number; port: number; name: string }[]>;
  resolveCaa(name: string): Promise<Record<string, unknown>[]>;
  resolvePtr(name: string): Promise<string[]>;
}

export const createResolver = (): DnsResolverLike =>
  new dns.Resolver({ timeout: DNS_TIMEOUT_MS, tries: 1 }) as unknown as DnsResolverLike;

/** The record lines of one type, as text. Names and strings come from the network and are cleaned. */
async function query(
  resolver: DnsResolverLike,
  name: string,
  type: DnsRecordType,
): Promise<string[]> {
  const clean = (value: unknown, max = 255): string => cleanText(String(value), max) ?? '';
  switch (type) {
    case 'A':
      return (await resolver.resolve4(name, { ttl: true })).map(
        (record) => `${clean(record.address, 64)}  TTL ${record.ttl}`,
      );
    case 'AAAA':
      return (await resolver.resolve6(name, { ttl: true })).map(
        (record) => `${clean(record.address, 64)}  TTL ${record.ttl}`,
      );
    case 'CNAME':
      return (await resolver.resolveCname(name)).map((value) => clean(value));
    case 'MX':
      return (await resolver.resolveMx(name)).map(
        (record) => `${record.priority} ${clean(record.exchange)}`,
      );
    case 'NS':
      return (await resolver.resolveNs(name)).map((value) => clean(value));
    case 'TXT':
      return (await resolver.resolveTxt(name)).map((chunks) => clean(chunks.join(''), 2048));
    case 'SOA': {
      const soa = await resolver.resolveSoa(name);
      return [
        `${clean(soa.nsname)} ${clean(soa.hostmaster)} ${soa.serial} ${soa.refresh} ${soa.retry} ${soa.expire} ${soa.minttl}`,
      ];
    }
    case 'SRV':
      return (await resolver.resolveSrv(name)).map(
        (record) => `${record.priority} ${record.weight} ${record.port} ${clean(record.name)}`,
      );
    case 'CAA':
      return (await resolver.resolveCaa(name)).map((record) => {
        // Node gives { critical, <tag>: value } and, in newer versions, type: 'CAA'.
        const critical = Number(record['critical'] ?? 0);
        const [tag, value] = Object.entries(record).find(
          ([key]) => key !== 'critical' && key !== 'type',
        ) ?? ['', ''];
        return `${critical} ${clean(tag, 32)} "${clean(value, 1024)}"`;
      });
    case 'PTR':
      return (await resolver.resolvePtr(name)).map((value) => clean(value));
  }
}

const STATUS: Record<string, DnsResult['status']> = {
  ENODATA: 'nodata',
  ENOTFOUND: 'notfound',
  ETIMEOUT: 'timeout',
  ECONNREFUSED: 'refused',
  EREFUSED: 'refused',
  ESERVFAIL: 'servfail',
};

export interface DnsDeps {
  readonly createResolver?: () => DnsResolverLike;
  /** The system's servers, as dns.getServers() returns them. */
  readonly systemServers?: () => string[];
  readonly now?: () => number;
}

/**
 * Sends one query to one server: the one given, or the first system server.
 * A PTR lookup of an address asks for its arpa name.
 */
export async function lookupDns(
  name: string,
  type: DnsRecordType,
  server: string | null,
  signal: AbortSignal,
  deps: DnsDeps = {},
): Promise<DnsResult> {
  const resolver = (deps.createResolver ?? createResolver)();
  const now = deps.now ?? (() => performance.now());
  const chosen =
    server === null ? ((deps.systemServers ?? (() => dns.getServers()))()[0] ?? null) : server;
  if (chosen === null) throw new Error('No DNS server is configured on this computer.');
  resolver.setServers([chosen]);
  const asked = type === 'PTR' && canonicalAddress(name) !== null ? (arpaName(name) ?? name) : name;
  const shown = cleanText(chosen, 64) ?? '';
  const onAbort = (): void => resolver.cancel();
  signal.addEventListener('abort', onAbort, { once: true });
  const started = now();
  try {
    const records = (await query(resolver, asked, type)).slice(0, MAX_RECORDS);
    return {
      server: shown,
      name: asked,
      elapsedMs: Math.round((now() - started) * 10) / 10,
      status: records.length > 0 ? 'ok' : 'nodata',
      records,
    };
  } catch (error) {
    signal.throwIfAborted();
    const code = (error as NodeJS.ErrnoException).code ?? '';
    return {
      server: shown,
      name: asked,
      elapsedMs: Math.round((now() - started) * 10) / 10,
      status: STATUS[code] ?? 'error',
      records: [],
    };
  } finally {
    signal.removeEventListener('abort', onAbort);
  }
}
