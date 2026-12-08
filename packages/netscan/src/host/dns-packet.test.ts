import { describe, expect, it } from 'vitest';
import { parseIpv4 } from '../shared/ipv4';
import {
  decodePtrAnswer,
  decodeResponse,
  encodeQuery,
  MAX_PACKET_BYTES,
  reverseLabels,
  TYPE_PTR,
  UNICAST_RESPONSE_BIT,
} from './dns-packet';

const question = reverseLabels(parseIpv4('192.168.1.23') as number);

const labels = (names: readonly string[]): number[] => [
  ...names.flatMap((label) => {
    const bytes = Buffer.from(label, 'utf8');
    return [bytes.length, ...bytes];
  }),
  0,
];

/** A response: header, the question, then one PTR answer whose name points back at the question. */
function ptrResponse(target: readonly string[], options: { id?: number } = {}): Uint8Array {
  const header = [
    (options.id ?? 7) >> 8,
    (options.id ?? 7) & 0xff,
    0x84,
    0x00,
    0,
    1,
    0,
    1,
    0,
    0,
    0,
    0,
  ];
  const q = [...labels(question), 0, TYPE_PTR, 0, 1];
  const data = labels(target);
  const answer = [
    0xc0,
    12,
    0,
    TYPE_PTR,
    0,
    1,
    0,
    0,
    0,
    120,
    data.length >> 8,
    data.length & 0xff,
    ...data,
  ];
  return Uint8Array.from([...header, ...q, ...answer]);
}

describe('encodeQuery', () => {
  it('writes one question with the QU bit when asked', () => {
    const packet = encodeQuery(0x1234, question, TYPE_PTR, true);
    const view = new DataView(packet.buffer);
    expect(view.getUint16(0)).toBe(0x1234);
    expect(view.getUint16(4)).toBe(1);
    expect(view.getUint16(packet.length - 4)).toBe(TYPE_PTR);
    expect(view.getUint16(packet.length - 2)).toBe(1 | UNICAST_RESPONSE_BIT);
    expect(
      new DataView(encodeQuery(1, question, TYPE_PTR, false).buffer).getUint16(packet.length - 2),
    ).toBe(1);
  });

  it('refuses empty and oversized labels', () => {
    expect(() => encodeQuery(1, ['', 'local'], TYPE_PTR, false)).toThrow();
    expect(() => encodeQuery(1, ['a'.repeat(64)], TYPE_PTR, false)).toThrow();
  });
});

describe('decodePtrAnswer', () => {
  it('reads the PTR target for the question', () => {
    expect(decodePtrAnswer(ptrResponse(['printer', 'local']), question)).toBe('printer.local');
  });

  it('ignores answers for another name', () => {
    const other = reverseLabels(parseIpv4('192.168.1.24') as number);
    expect(decodePtrAnswer(ptrResponse(['printer', 'local']), other)).toBeNull();
  });

  it('strips control and bidi characters from names', () => {
    expect(decodePtrAnswer(ptrResponse(['bad\u0007\u202ename', 'local']), question)).toBe(
      'badname.local',
    );
  });

  it('returns null, never throws, for a table of bad inputs', () => {
    const good = ptrResponse(['printer', 'local']);
    const loop = Uint8Array.from(good);
    // Point the answer name at itself.
    const answerAt = 12 + labels(question).length + 4;
    loop[answerAt + 1] = answerAt;
    const forward = Uint8Array.from(good);
    forward[answerAt + 1] = 200;
    const longLabel = Uint8Array.from(good);
    longLabel[12] = 64;
    const query = Uint8Array.from(good);
    query[2] = 0x04;
    const hugeLength = Uint8Array.from(good);
    hugeLength[answerAt + 10] = 0xff;
    const manyQuestions = Uint8Array.from(good);
    manyQuestions[4] = 0xff;
    const cases: [string, Uint8Array][] = [
      ['empty', new Uint8Array(0)],
      ['short header', good.subarray(0, 11)],
      ['not a response', query],
      ['self pointer', loop],
      ['forward pointer', forward],
      ['label over 63', longLabel],
      ['data past end', hugeLength],
      ['too many questions', manyQuestions],
      ['oversized packet', new Uint8Array(MAX_PACKET_BYTES + 1)],
    ];
    for (let cut = 1; cut < good.length; cut += 1)
      cases.push([`truncated at ${cut}`, good.subarray(0, cut)]);
    let seed = 42;
    const random = (): number => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed;
    };
    for (let round = 0; round < 500; round += 1) {
      const mutated = Uint8Array.from(good);
      for (let flips = 0; flips < 1 + (random() % 4); flips += 1) {
        mutated[random() % mutated.length] = random() & 0xff;
      }
      cases.push([`mutation ${round}`, mutated]);
      cases.push([
        `noise ${round}`,
        Uint8Array.from({ length: random() % 80 }, () => random() & 0xff),
      ]);
    }
    for (const [label, packet] of cases) {
      expect(() => decodePtrAnswer(packet, question), label).not.toThrow();
      expect(() => decodeResponse(packet), label).not.toThrow();
    }
    for (const [label, packet] of cases.slice(0, 9 + good.length - 1)) {
      expect(decodePtrAnswer(packet, question), label).toBeNull();
    }
  });

  it('refuses names longer than 255 bytes', () => {
    const target = Array.from({ length: 5 }, () => 'a'.repeat(60));
    expect(decodePtrAnswer(ptrResponse(target), question)).toBeNull();
  });
});
