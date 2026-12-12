import { describe, expect, it } from 'vitest';
import type { ApiError, ApiErrorCode } from '@boafodesk/contracts';
import { errorText } from './errors';
import { translate } from './fake-api';
import { apiclientStrings } from '../strings';

const ORIGIN = 'https://api.example.com';

const SAMPLES: ApiError[] = [
  { code: 'cert-invalid', hostname: 'h.example', reason: 'expired', certificate: null },
  {
    code: 'redirect-needs-confirmation',
    status: 307,
    fromOrigin: ORIGIN,
    toOrigin: 'https://b.example',
  },
  { code: 'too-many-redirects', limit: 10 },
  { code: 'secret-origin-denied', secretName: 'token', origin: ORIGIN },
  { code: 'unresolved-variable', name: 'host', secret: false, vaultLocked: false },
  { code: 'unresolved-variable', name: 'token', secret: true, vaultLocked: false },
  { code: 'unresolved-variable', name: 'token', secret: true, vaultLocked: true },
  { code: 'forbidden-header', name: 'Host', reason: 'forbidden' },
  { code: 'forbidden-header', name: 'X-A', reason: 'invalid' },
  { code: 'too-large', what: 'body', limit: 5 },
  { code: 'too-large', what: 'headers', limit: 5 },
  { code: 'cancelled' },
  { code: 'timeout', afterMs: 60000 },
  { code: 'network', message: 'net::ERR_CONNECTION_REFUSED' },
  { code: 'invalid-url', message: 'bad' },
  { code: 'spec-needs-consent', origins: [ORIGIN] },
  { code: 'spec-too-large', what: 'document', limit: 1 },
  { code: 'spec-too-large', what: 'documents', limit: 1 },
  { code: 'spec-too-large', what: 'total', limit: 1 },
  { code: 'spec-too-large', what: 'nodes', limit: 1 },
  { code: 'spec-too-large', what: 'aliases', limit: 1 },
  { code: 'spec-timeout', afterMs: 20000 },
  { code: 'parse-error', message: 'bad', line: null },
  { code: 'parse-error', message: 'bad', line: 4 },
];

const ALL_CODES: ApiErrorCode[] = [
  'cert-invalid',
  'redirect-needs-confirmation',
  'too-many-redirects',
  'secret-origin-denied',
  'unresolved-variable',
  'forbidden-header',
  'too-large',
  'cancelled',
  'timeout',
  'network',
  'invalid-url',
  'spec-needs-consent',
  'spec-too-large',
  'spec-timeout',
  'parse-error',
];

describe('errorText', () => {
  it('covers every error code in the contract', () => {
    expect(new Set(SAMPLES.map((sample) => sample.code))).toEqual(new Set(ALL_CODES));
  });

  it.each(SAMPLES.map((sample) => [JSON.stringify(sample), sample] as const))(
    'has a string for %s',
    (_name, sample) => {
      const text = errorText(sample, translate);
      const key = text.split(' {')[0] ?? '';
      expect(apiclientStrings[key]).toBeTypeOf('string');
    },
  );

  it('names the header for forbidden-header', () => {
    const text = errorText(
      { code: 'forbidden-header', name: 'Host', reason: 'forbidden' },
      (key, values) => `${apiclientStrings[key] as string}|${JSON.stringify(values)}`,
    );
    expect(text).toContain('"Host"');
  });
});
