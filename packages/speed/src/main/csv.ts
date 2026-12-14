import type { SpeedNetwork, SpeedResult } from '@boafodesk/contracts';

export const CSV_COLUMNS = [
  'started_at',
  'provider',
  'network',
  'network_id',
  'trigger',
  'download_mbps',
  'upload_mbps',
  'latency_ms',
  'jitter_ms',
  'server',
  'public_ip',
] as const;

/**
 * A text cell. Cells that a spreadsheet would read as a formula get a
 * leading single quote, and cells with separators, quotes or line breaks are
 * quoted with inner quotes doubled (RFC 4180).
 */
export function textCell(value: string | null): string {
  if (value === null) return '';
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

const numberCell = (value: number | null, scale = 1): string =>
  value === null ? '' : String(Number((value / scale).toFixed(3)));

/**
 * The label a user sees for a network: their name, else the SSID. Without
 * either, the kind id ("wifi", "ethernet", "unknown"): main has no translated
 * labels, and the id is stable for whoever reads the file.
 */
export function networkLabel(network: SpeedNetwork | undefined, networkId: string): string {
  if (!network) return networkId === 'unknown' ? 'unknown' : '';
  return network.name ?? (network.detectedLabel || network.kind);
}

/**
 * Results as CSV with a header row and CRLF line ends. Only the network's
 * hashed id and label are written: the gateway address and MAC are never
 * stored, so they cannot leak here. The public IP is there only for tests
 * run while the user recorded it.
 */
export function resultsToCsv(
  results: readonly SpeedResult[],
  networks: readonly SpeedNetwork[],
): string {
  const byId = new Map(networks.map((network) => [network.id, network]));
  const lines = [CSV_COLUMNS.join(',')];
  for (const result of results) {
    lines.push(
      [
        new Date(result.startedAt).toISOString(),
        textCell(result.provider),
        textCell(networkLabel(byId.get(result.networkId), result.networkId)),
        textCell(result.networkId),
        textCell(result.trigger),
        numberCell(result.downloadBps, 1e6),
        numberCell(result.uploadBps, 1e6),
        numberCell(result.latencyMs),
        numberCell(result.jitterMs),
        textCell(result.server),
        textCell(result.publicIp),
      ].join(','),
    );
  }
  return `${lines.join('\r\n')}\r\n`;
}

/** boafodesk-speed-YYYY-MM-DD.csv, in local time. */
export function defaultCsvName(now: Date): string {
  const pad = (value: number): string => String(value).padStart(2, '0');
  return `boafodesk-speed-${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}.csv`;
}
