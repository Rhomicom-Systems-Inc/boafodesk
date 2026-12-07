import { X509Certificate } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { createTestCertificate } from './certificate';

describe('createTestCertificate', () => {
  it('always encodes a serial that parses', () => {
    // A random serial with a zero top byte made about 1 in 512 certificates unreadable.
    for (let i = 0; i < 1000; i += 1) {
      const { cert } = createTestCertificate();
      expect(() => new X509Certificate(cert)).not.toThrow();
    }
  });
});
