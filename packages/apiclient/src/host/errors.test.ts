import { describe, expect, it } from 'vitest';
import { mapTransportError, stripQueries } from './errors';

describe('stripQueries', () => {
  it('removes query strings and fragments from every URL', () => {
    expect(stripQueries('a https://x.test/p?k=v#f b http://y.test/?q c')).toBe(
      'a https://x.test/p b http://y.test/ c',
    );
  });

  it('cuts long messages to 1024 characters', () => {
    expect(stripQueries('x'.repeat(2000))).toHaveLength(1024);
  });
});

describe('mapTransportError', () => {
  it('maps net errors to contract codes', () => {
    expect(
      mapTransportError(new Error('net::ERR_CERT_DATE_INVALID'), 'https://h.test:9/x'),
    ).toEqual({
      code: 'cert-invalid',
      hostname: 'h.test',
      reason: 'net::ERR_CERT_DATE_INVALID',
      certificate: null,
    });
    expect(mapTransportError(new Error('net::ERR_INVALID_URL'), 'x')).toEqual({
      code: 'invalid-url',
      message: 'net::ERR_INVALID_URL',
    });
    expect(mapTransportError(new Error('net::ERR_CONNECTION_REFUSED'), 'x')).toEqual({
      code: 'network',
      message: 'net::ERR_CONNECTION_REFUSED',
    });
  });
});
