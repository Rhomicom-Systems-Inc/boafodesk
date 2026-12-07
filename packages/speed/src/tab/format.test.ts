import { describe, expect, it } from 'vitest';
import { formatMs, formatRate, formatTime, networkLabel } from './format';
import { translate } from './fake-api';

describe('formatRate', () => {
  it('scales precision with size', () => {
    expect(formatRate(1_234_000, 'en-US')).toBe('1.23 Mbps');
    expect(formatRate(45_670_000, 'en-US')).toBe('45.7 Mbps');
    expect(formatRate(345_600_000, 'en-US')).toBe('346 Mbps');
  });

  it('switches to Gbps and handles null', () => {
    expect(formatRate(2_500_000_000, 'en-US')).toBe('2.50 Gbps');
    expect(formatRate(null, 'en-US')).toBe('');
  });

  it('uses the locale', () => {
    expect(formatRate(1_500_000, 'de-DE')).toBe('1,50 Mbps');
  });
});

describe('formatMs', () => {
  it('uses one decimal below 10 ms', () => {
    expect(formatMs(4.26, 'en-US')).toBe('4.3 ms');
    expect(formatMs(23.4, 'en-US')).toBe('23 ms');
    expect(formatMs(null, 'en-US')).toBe('');
  });
});

describe('formatTime', () => {
  it('formats date and time for the locale', () => {
    const text = formatTime(Date.UTC(2026, 0, 2, 12, 0), 'en-US');
    expect(text).toContain('2026');
  });
});

describe('networkLabel', () => {
  it('prefers the name, then the detected label, then the kind', () => {
    expect(networkLabel({ name: 'Home', detectedLabel: 'ssid', kind: 'wifi' }, translate)).toBe(
      'Home',
    );
    expect(networkLabel({ name: null, detectedLabel: 'ssid', kind: 'wifi' }, translate)).toBe(
      'ssid',
    );
    expect(networkLabel({ name: null, detectedLabel: '', kind: 'ethernet' }, translate)).toBe(
      'kind.ethernet',
    );
  });
});
