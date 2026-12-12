import { describe, expect, it } from 'vitest';
import { desEncryptBlock, vncAuthResponse, vncPasswordKey } from './des';

const hex = (value: string): Buffer => Buffer.from(value, 'hex');

/** Independent bit reversal for the checks below: via a binary string. */
function reversed(byte: number): number {
  return Number.parseInt(byte.toString(2).padStart(8, '0').split('').reverse().join(''), 2);
}

describe('desEncryptBlock', () => {
  it('matches the classic FIPS walk-through vector', () => {
    const out = desEncryptBlock(hex('133457799BBCDFF1'), hex('0123456789ABCDEF'));
    expect(Buffer.from(out).toString('hex')).toBe('85e813540f0ab405');
  });

  it('matches the all-zero key and block vector', () => {
    const out = desEncryptBlock(Buffer.alloc(8), Buffer.alloc(8));
    expect(Buffer.from(out).toString('hex')).toBe('8ca64de9c1b123a7');
  });

  it('matches more published vectors', () => {
    const vectors: [string, string, string][] = [
      ['0123456789abcdef', '4e6f772069732074', '3fa40e8a984d4815'],
      ['ffffffffffffffff', 'ffffffffffffffff', '7359b2163e4edc58'],
      ['0101010101010101', '95f8a5e5dd31d900', '8000000000000000'],
    ];
    for (const [key, plain, cipher] of vectors) {
      expect(Buffer.from(desEncryptBlock(hex(key), hex(plain))).toString('hex')).toBe(cipher);
    }
  });

  it('refuses keys and blocks of the wrong size', () => {
    expect(() => desEncryptBlock(Buffer.alloc(7), Buffer.alloc(8))).toThrow();
    expect(() => desEncryptBlock(Buffer.alloc(8), Buffer.alloc(9))).toThrow();
  });
});

describe('vncPasswordKey', () => {
  it('reverses the bits of each password byte', () => {
    const key = vncPasswordKey('password');
    expect([...key]).toEqual([...Buffer.from('password', 'latin1')].map(reversed));
    expect(key.toString('hex')).toBe('0e86ceceeef64e26');
  });

  it('zero pads short passwords and uses all zeros for an empty one', () => {
    expect(vncPasswordKey('').equals(Buffer.alloc(8))).toBe(true);
    expect([...vncPasswordKey('ab')]).toEqual([reversed(0x61), reversed(0x62), 0, 0, 0, 0, 0, 0]);
  });

  it('uses only the first 8 characters', () => {
    expect(vncPasswordKey('abcdefghXYZ').equals(vncPasswordKey('abcdefgh'))).toBe(true);
  });

  it('takes Latin-1 bytes', () => {
    expect(vncPasswordKey('é')[0]).toBe(reversed(0xe9));
  });
});

describe('vncAuthResponse', () => {
  it('encrypts both halves of the challenge with the reversed key', () => {
    const challenge = hex('00112233445566778899aabbccddeeff');
    const key = vncPasswordKey('secret');
    const expected = Buffer.concat([
      desEncryptBlock(key, challenge.subarray(0, 8)),
      desEncryptBlock(key, challenge.subarray(8)),
    ]);
    expect(vncAuthResponse(challenge, key).equals(expected)).toBe(true);
  });

  it('gives the known answer for the zero challenge and the empty password', () => {
    const out = vncAuthResponse(Buffer.alloc(16), vncPasswordKey(''));
    expect(out.toString('hex')).toBe('8ca64de9c1b123a7'.repeat(2));
  });

  it('refuses a challenge that is not 16 bytes', () => {
    expect(() => vncAuthResponse(Buffer.alloc(8), vncPasswordKey('x'))).toThrow();
  });
});
