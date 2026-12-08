import { describe, expect, it } from 'vitest';
import { diffScans } from './diff';
import { host } from './test-support';

describe('diffScans', () => {
  it('finds added, removed, changed and unchanged hosts by IP', () => {
    const before = [
      host('10.0.0.2', { mac: 'aa:bb:cc:dd:ee:01' }),
      host('10.0.0.10', { openPorts: [{ port: 22, service: 'ssh' }] }),
      host('10.0.0.3'),
      host('10.0.0.9', { alive: false }),
    ];
    const after = [
      host('10.0.0.10', {
        openPorts: [
          { port: 22, service: null },
          { port: 80, service: 'http' },
        ],
        rttMs: 9,
      }),
      host('10.0.0.3', { rttMs: 50 }),
      host('10.0.0.4'),
      host('10.0.0.9'),
    ];
    const diff = diffScans(before, after);
    expect(diff.added.map((entry) => entry.ip)).toEqual(['10.0.0.4', '10.0.0.9']);
    expect(diff.removed.map((entry) => entry.ip)).toEqual(['10.0.0.2']);
    expect(diff.changed).toHaveLength(1);
    expect(diff.changed[0]?.after.ip).toBe('10.0.0.10');
    expect(diff.changed[0]?.fields).toEqual(['openPorts']);
    // A different round trip alone is not a change.
    expect(diff.unchanged).toBe(1);
  });

  it('treats unchecked ports as different from no open ports', () => {
    const diff = diffScans(
      [host('10.0.0.1', { openPorts: null })],
      [host('10.0.0.1', { openPorts: [] })],
    );
    expect(diff.changed[0]?.fields).toEqual(['openPorts']);
  });
});
