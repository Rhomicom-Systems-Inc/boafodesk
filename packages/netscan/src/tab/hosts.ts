import { ADDRESS_FORMS, type LinkKind, type ScanHost } from '@boafodesk/contracts';

export type SortColumn = 'ip' | 'name' | 'mac' | 'vendor' | 'rtt' | 'ports';
export type SortDirection = 'asc' | 'desc';

export const SORT_COLUMNS: readonly SortColumn[] = ['ip', 'name', 'mac', 'vendor', 'rtt', 'ports'];

/** An IPv4 address as a number, so 10.0.0.9 sorts before 10.0.0.10. */
export function ipToNumber(ip: string): number {
  return ip.split('.').reduce((total, part) => total * 256 + Number(part), 0);
}

/** The best name a host has: mDNS, then NetBIOS, then reverse DNS. Null when it has none. */
export function bestName(host: ScanHost): string | null {
  return host.mdnsName ?? host.netbiosName ?? host.reverseDns;
}

/** Merges a batch into the map. A later entry for an ip replaces the earlier one. */
export function mergeHosts(into: Map<string, ScanHost>, batch: readonly ScanHost[]): void {
  for (const host of batch) into.set(host.ip, host);
}

export function portText(
  host: ScanHost,
  withService: (port: number, service: string) => string,
): string {
  if (host.openPorts === null) return '';
  return host.openPorts
    .map((open) =>
      open.service === null ? String(open.port) : withService(open.port, open.service),
    )
    .join(', ');
}

/** True when the host matches every word of the filter, in any visible field. */
export function matchesFilter(host: ScanHost, filter: string): boolean {
  const words = filter.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;
  const haystack = [
    host.ip,
    bestName(host),
    host.reverseDns,
    host.mac,
    host.vendor,
    ...(host.openPorts ?? []).flatMap((open) => [String(open.port), open.service]),
  ]
    .filter((part): part is string => part !== null)
    .join('\n')
    .toLowerCase();
  return words.every((word) => haystack.includes(word));
}

type SortKey = number | string | null;

function sortKey(host: ScanHost, column: SortColumn): SortKey {
  switch (column) {
    case 'ip':
      return ipToNumber(host.ip);
    case 'name':
      return bestName(host)?.toLowerCase() ?? null;
    case 'mac':
      return host.mac;
    case 'vendor':
      return host.vendor?.toLowerCase() ?? null;
    case 'rtt':
      return host.rttMs;
    case 'ports':
      return host.openPorts === null ? null : host.openPorts.length;
  }
}

/** Filters and sorts. Hosts without a value for the column go last in either direction. */
export function viewHosts(
  hosts: Iterable<ScanHost>,
  filter: string,
  column: SortColumn,
  direction: SortDirection,
): ScanHost[] {
  const rows: { host: ScanHost; key: SortKey; ip: number }[] = [];
  for (const host of hosts) {
    if (!host.alive || !matchesFilter(host, filter)) continue;
    rows.push({ host, key: sortKey(host, column), ip: ipToNumber(host.ip) });
  }
  const sign = direction === 'asc' ? 1 : -1;
  rows.sort((a, b) => {
    if (a.key === null || b.key === null) {
      if (a.key === b.key) return a.ip - b.ip;
      return a.key === null ? 1 : -1;
    }
    const order = a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
    return order !== 0 ? order * sign : a.ip - b.ip;
  });
  return rows.map((row) => row.host);
}

const SSH_DEFAULT_PORT = 22;

/**
 * The port to use for SSH and SFTP: an open port the scan named "ssh", else
 * 22 when it is open or the ports were not scanned. Null when the scan found
 * other ports but no SSH.
 */
export function sshPort(host: ScanHost): number | null {
  const ports = host.openPorts;
  const named = ports?.find((open) => open.service === 'ssh')?.port;
  if (named !== undefined) return named;
  if (ports === null || ports.some((open) => open.port === SSH_DEFAULT_PORT)) {
    return SSH_DEFAULT_PORT;
  }
  return null;
}

/** The first open port in 5900-5910 (VNC displays :0 to :10), or null. */
export function vncPort(host: ScanHost): number | null {
  return host.openPorts?.find((open) => open.port >= 5900 && open.port <= 5910)?.port ?? null;
}

const WEB_PORTS: readonly { port: number; scheme: 'https' | 'http' }[] = [
  { port: 443, scheme: 'https' },
  { port: 8443, scheme: 'https' },
  { port: 80, scheme: 'http' },
  { port: 8080, scheme: 'http' },
];

/** Web addresses for the open web ports of a host, built from its IP and never from a name. */
export function webUrls(host: ScanHost): string[] {
  const open = new Set(host.openPorts?.map((item) => item.port));
  return WEB_PORTS.filter((web) => open.has(web.port)).map((web) => {
    const isDefault =
      (web.scheme === 'https' && web.port === 443) || (web.scheme === 'http' && web.port === 80);
    return `${web.scheme}://${host.ip}${isDefault ? '' : `:${web.port}`}/`;
  });
}

/** An action of the host menu and the address it opens. */
export interface HostLink {
  readonly kind: LinkKind;
  readonly text: string;
}

function linkText(kind: LinkKind, ip: string, port: number): string {
  return `${kind}://${ip}${port === ADDRESS_FORMS[kind].defaultPort ? '' : `:${port}`}`;
}

/**
 * The addresses the host menu offers for one host, built from its IP and
 * never from a name: SSH and SFTP for the SSH port, FTP and FTPS for 21, VNC
 * for 5900-5910 and the API client for the first web port.
 */
export function hostLinks(host: ScanHost): HostLink[] {
  const links: HostLink[] = [];
  const ssh = sshPort(host);
  if (ssh !== null) {
    links.push({ kind: 'ssh', text: linkText('ssh', host.ip, ssh) });
    links.push({ kind: 'sftp', text: linkText('sftp', host.ip, ssh) });
  }
  if (host.openPorts?.some((open) => open.port === 21)) {
    links.push({ kind: 'ftp', text: linkText('ftp', host.ip, 21) });
    links.push({ kind: 'ftps', text: linkText('ftps', host.ip, 21) });
  }
  const vnc = vncPort(host);
  if (vnc !== null) links.push({ kind: 'vnc', text: linkText('vnc', host.ip, vnc) });
  const web = webUrls(host)[0];
  if (web !== undefined)
    links.push({ kind: web.startsWith('https') ? 'https' : 'http', text: web });
  return links;
}
