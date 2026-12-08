import { describe, expect, it } from 'vitest';
import { decodeNodeStatus, encodeNetbiosName, encodeNodeStatusQuery } from './netbios-packet';

interface Entry {
  readonly name: string;
  readonly suffix: number;
  readonly group?: boolean;
}

const wildcardName = [
  32,
  ...Buffer.from(encodeNetbiosName(Uint8Array.from([0x2a, ...new Array(15).fill(0)]))),
  0,
];

function nodeStatus(id: number, entries: readonly Entry[]): Uint8Array {
  const data = [
    entries.length,
    ...entries.flatMap((entry) => [
      ...Buffer.from(entry.name.padEnd(15, ' '), 'latin1'),
      entry.suffix,
      entry.group ? 0x84 : 0x04,
      0x00,
    ]),
    ...new Array(46).fill(0),
  ];
  return Uint8Array.from([
    id >> 8,
    id & 0xff,
    0x84,
    0x00,
    0,
    0,
    0,
    1,
    0,
    0,
    0,
    0,
    ...wildcardName,
    0,
    0x21,
    0,
    1,
    0,
    0,
    0,
    0,
    data.length >> 8,
    data.length & 0xff,
    ...data,
  ]);
}

describe('NetBIOS node status', () => {
  it('encodes the wildcard query', () => {
    const query = encodeNodeStatusQuery(0xabcd);
    expect(query[0]).toBe(0xab);
    expect(query[1]).toBe(0xcd);
    expect(Buffer.from(query.subarray(13, 45)).toString('latin1')).toBe(`CK${'A'.repeat(30)}`);
    expect(query[query.length - 3]).toBe(0x21);
  });

  it('prefers the workstation name and skips group names', () => {
    const packet = nodeStatus(9, [
      { name: 'WORKGROUP', suffix: 0x00, group: true },
      { name: 'FILESRV', suffix: 0x20 },
      { name: 'DESKTOP-7', suffix: 0x00 },
    ]);
    expect(decodeNodeStatus(packet, 9)).toBe('DESKTOP-7');
  });

  it('falls back to the first unique name', () => {
    expect(decodeNodeStatus(nodeStatus(9, [{ name: 'NAS', suffix: 0x20 }]), 9)).toBe('NAS');
  });

  it('rejects another id and cleans control characters', () => {
    expect(decodeNodeStatus(nodeStatus(9, [{ name: 'PC', suffix: 0 }]), 10)).toBeNull();
    expect(decodeNodeStatus(nodeStatus(9, [{ name: 'P\u0001C\u0085', suffix: 0 }]), 9)).toBe('PC');
  });

  it('returns null, never throws, for bad inputs', () => {
    const good = nodeStatus(9, [{ name: 'PC', suffix: 0 }]);
    const lyingCount = Uint8Array.from(good);
    lyingCount[12 + wildcardName.length + 10] = 200;
    expect(decodeNodeStatus(lyingCount, 9)).toBeNull();
    for (let cut = 0; cut < good.length - 46; cut += 1) {
      expect(() => decodeNodeStatus(good.subarray(0, cut), 9)).not.toThrow();
      expect(decodeNodeStatus(good.subarray(0, cut), 9)).toBeNull();
    }
    let seed = 7;
    for (let round = 0; round < 500; round += 1) {
      const mutated = Uint8Array.from(good);
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      mutated[seed % mutated.length] = seed & 0xff;
      expect(() => decodeNodeStatus(mutated, 9)).not.toThrow();
    }
  });
});
