import type { ScanDiff, ScanHost, ScanHostField } from '@boafodesk/contracts';
import { parseIpv4 } from '../shared/ipv4';

const FIELDS: readonly ScanHostField[] = [
  'mac',
  'vendor',
  'reverseDns',
  'mdnsName',
  'netbiosName',
  'openPorts',
];

const portsKey = (host: ScanHost): string =>
  host.openPorts === null ? 'null' : host.openPorts.map((entry) => entry.port).join(',');

const sameField = (before: ScanHost, after: ScanHost, field: ScanHostField): boolean =>
  field === 'openPorts' ? portsKey(before) === portsKey(after) : before[field] === after[field];

const byIp = (a: ScanHost, b: ScanHost): number => (parseIpv4(a.ip) ?? 0) - (parseIpv4(b.ip) ?? 0);

/**
 * What changed from an older scan to a newer one, matched by IP address.
 * Only alive hosts count. Open ports compare by port number.
 */
export function diffScans(before: readonly ScanHost[], after: readonly ScanHost[]): ScanDiff {
  const old = new Map(before.filter((host) => host.alive).map((host) => [host.ip, host]));
  const diff: ScanDiff = { added: [], removed: [], changed: [], unchanged: 0 };
  const seen = new Set<string>();
  for (const host of [...after].sort(byIp)) {
    if (!host.alive || seen.has(host.ip)) continue;
    seen.add(host.ip);
    const previous = old.get(host.ip);
    if (!previous) {
      diff.added.push(host);
      continue;
    }
    const fields = FIELDS.filter((field) => !sameField(previous, host, field));
    if (fields.length > 0) diff.changed.push({ before: previous, after: host, fields });
    else diff.unchanged += 1;
  }
  diff.removed = [...old.values()].filter((host) => !seen.has(host.ip)).sort(byIp);
  return diff;
}
