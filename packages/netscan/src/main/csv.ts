import type { ScanHost } from '@boafodesk/contracts';

export const CSV_COLUMNS = [
  'ip',
  'rtt_ms',
  'mac',
  'vendor',
  'reverse_dns',
  'mdns_name',
  'netbios_name',
  'open_ports',
] as const;

/**
 * A text cell. Cells a spreadsheet would read as a formula get a leading
 * single quote, and cells with separators, quotes or line breaks are quoted
 * with inner quotes doubled (RFC 4180).
 */
export function textCell(value: string | null): string {
  if (value === null) return '';
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

/** "22/ssh 80/http 8081", or empty when ports were not checked. */
const portsCell = (host: ScanHost): string =>
  host.openPorts === null
    ? ''
    : textCell(
        host.openPorts
          .map((entry) => (entry.service ? `${entry.port}/${entry.service}` : String(entry.port)))
          .join(' '),
      );

/** The alive hosts as CSV with a header row and CRLF line ends. */
export function hostsToCsv(hosts: readonly ScanHost[]): string {
  const lines = [CSV_COLUMNS.join(',')];
  for (const host of hosts) {
    if (!host.alive) continue;
    lines.push(
      [
        textCell(host.ip),
        host.rttMs === null ? '' : String(host.rttMs),
        textCell(host.mac),
        textCell(host.vendor),
        textCell(host.reverseDns),
        textCell(host.mdnsName),
        textCell(host.netbiosName),
        portsCell(host),
      ].join(','),
    );
  }
  return `${lines.join('\r\n')}\r\n`;
}

/** boafodesk-scan-YYYY-MM-DD.csv, in local time. */
export function defaultCsvName(now: Date): string {
  const pad = (value: number): string => String(value).padStart(2, '0');
  return `boafodesk-scan-${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}.csv`;
}
