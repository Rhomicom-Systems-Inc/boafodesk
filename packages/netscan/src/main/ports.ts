import type { OpenPort, PortProfile } from '@boafodesk/contracts';

/** Most ports a custom list may name. */
export const MAX_CUSTOM_PORTS = 4096;

/** Well-known TCP services, by port. Names follow the usual registry names, shortened. */
const SERVICES: ReadonlyMap<number, string> = new Map([
  [21, 'ftp'],
  [22, 'ssh'],
  [23, 'telnet'],
  [25, 'smtp'],
  [53, 'dns'],
  [80, 'http'],
  [88, 'kerberos'],
  [110, 'pop3'],
  [111, 'rpcbind'],
  [135, 'msrpc'],
  [139, 'netbios-ssn'],
  [143, 'imap'],
  [389, 'ldap'],
  [443, 'https'],
  [445, 'smb'],
  [465, 'smtps'],
  [515, 'lpd'],
  [548, 'afp'],
  [554, 'rtsp'],
  [587, 'submission'],
  [631, 'ipp'],
  [636, 'ldaps'],
  [873, 'rsync'],
  [990, 'ftps'],
  [993, 'imaps'],
  [995, 'pop3s'],
  [1433, 'mssql'],
  [1883, 'mqtt'],
  [2049, 'nfs'],
  [3000, 'http-dev'],
  [3306, 'mysql'],
  [3389, 'rdp'],
  [5000, 'upnp'],
  [5060, 'sip'],
  [5432, 'postgresql'],
  [5900, 'vnc'],
  [5985, 'winrm'],
  [6379, 'redis'],
  [8000, 'http-alt'],
  [8080, 'http-proxy'],
  [8443, 'https-alt'],
  [8883, 'mqtts'],
  [9100, 'jetdirect'],
  [27017, 'mongodb'],
]);

/** The ports of the "common" profile: every port with a known service. */
export const COMMON_PORTS: readonly number[] = [...SERVICES.keys()].sort((a, b) => a - b);

export const serviceName = (port: number): string | null => SERVICES.get(port) ?? null;

export const toOpenPorts = (ports: Iterable<number>): OpenPort[] =>
  [...new Set(ports)].sort((a, b) => a - b).map((port) => ({ port, service: serviceName(port) }));

export type ParsedPorts = { ok: true; ports: number[] } | { ok: false; error: string };

const PORT = /^(6553[0-5]|655[0-2]\d|65[0-4]\d\d|6[0-4]\d{3}|[1-5]\d{4}|[1-9]\d{0,3})$/;

/** Parses "22, 80, 8000-8100". Ports are 1 to 65535, at most MAX_CUSTOM_PORTS of them. */
export function parsePortList(text: string): ParsedPorts {
  const tokens = text.split(/[\s,]+/).filter((token) => token !== '');
  if (tokens.length === 0) return { ok: false, error: 'Enter at least one port.' };
  const ports = new Set<number>();
  for (const token of tokens) {
    const [first, last, extra] = token.split('-');
    if (
      extra !== undefined ||
      !first ||
      !PORT.test(first) ||
      (last !== undefined && !PORT.test(last))
    ) {
      return { ok: false, error: `"${token.slice(0, 32)}" is not a port or port range.` };
    }
    const start = Number(first);
    const end = last === undefined ? start : Number(last);
    if (end < start) return { ok: false, error: `"${token.slice(0, 32)}" ends before it starts.` };
    if (end - start + 1 > MAX_CUSTOM_PORTS) {
      return { ok: false, error: `A custom list covers at most ${MAX_CUSTOM_PORTS} ports.` };
    }
    for (let port = start; port <= end; port += 1) ports.add(port);
    if (ports.size > MAX_CUSTOM_PORTS) {
      return { ok: false, error: `A custom list covers at most ${MAX_CUSTOM_PORTS} ports.` };
    }
  }
  return { ok: true, ports: [...ports].sort((a, b) => a - b) };
}

/** The ports a profile checks, sorted. */
export function profilePorts(profile: PortProfile): ParsedPorts {
  switch (profile.kind) {
    case 'none':
      return { ok: true, ports: [] };
    case 'common':
      return { ok: true, ports: [...COMMON_PORTS] };
    case 'custom':
      return parsePortList(profile.ports);
    case 'full':
      return { ok: true, ports: Array.from({ length: 65535 }, (_, index) => index + 1) };
  }
}
