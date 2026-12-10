import type { OpenPort, PortProfile } from '@boafodesk/contracts';
import { parsePortList, type ParsedPorts } from '../shared/port-list';

export { MAX_CUSTOM_PORTS, parsePortList, type ParsedPorts } from '../shared/port-list';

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
