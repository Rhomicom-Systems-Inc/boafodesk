import type { NetworkKind, SpeedNetwork } from '@boafodesk/contracts';
import type { Translate } from './dom';

/** Formats a rate in bits per second as Mbps (or Gbps from 1000 Mbps). Null gives "". */
export function formatRate(bps: number | null, locale?: string): string {
  if (bps === null) return '';
  const mbps = bps / 1e6;
  const [value, unit] = mbps >= 1000 ? [mbps / 1000, 'Gbps'] : [mbps, 'Mbps'];
  const digits = value < 10 ? 2 : value < 100 ? 1 : 0;
  const text = new Intl.NumberFormat(locale, {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  }).format(value);
  return `${text} ${unit}`;
}

/** Formats milliseconds with one decimal below 10 ms. Null gives "". */
export function formatMs(ms: number | null, locale?: string): string {
  if (ms === null) return '';
  const digits = ms < 10 ? 1 : 0;
  const text = new Intl.NumberFormat(locale, {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  }).format(ms);
  return `${text} ms`;
}

/** Date and time in the user's locale. */
export function formatTime(epochMs: number, locale?: string): string {
  return new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(
    epochMs,
  );
}

/** The user's name, else the detected label, else a translated kind label. */
export function networkLabel(
  network: Pick<SpeedNetwork, 'name' | 'detectedLabel' | 'kind'>,
  t: Translate,
): string {
  if (network.name !== null) return network.name;
  if (network.detectedLabel !== '') return network.detectedLabel;
  return t(`kind.${network.kind satisfies NetworkKind}`);
}
