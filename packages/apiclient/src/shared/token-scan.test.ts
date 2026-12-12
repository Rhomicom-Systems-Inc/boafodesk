import { describe, expect, it } from 'vitest';
import type { ApiRequestTemplate } from '@boafodesk/contracts';
import { escapeTemplateText } from './template-text';
import {
  scanForTokens,
  maskTemplate,
  maskText,
  scanEnvironments,
  scanTemplate,
  TOKEN_MASK,
} from './token-scan';

const JWT =
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIiwibmFtZSI6IkpvaG4ifQ.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c';
const RANDOM = 'q8ZtP3vXk9LmW2rB7nYc4HdF6sJg1QaE';

const reasons = (text: string): string[] => scanForTokens(text).map((span) => span.reason);

/** A GET template with `change` applied. */
const template = (change: Partial<ApiRequestTemplate> = {}): ApiRequestTemplate => ({
  version: 1,
  name: 'Request',
  method: 'GET',
  url: 'https://api.example.com/items',
  pathParams: [],
  params: [],
  headers: [],
  body: { kind: 'none' },
  auth: { kind: 'none' },
  ...change,
});

describe('scanForTokens', () => {
  it('finds a Bearer value and masks only the token', () => {
    expect(reasons('Bearer abcdef123456')).toEqual(['bearer']);
    expect(maskText('Bearer abcdef123456')).toBe(`Bearer ${TOKEN_MASK}`);
  });

  it('finds a Basic credential but not the word Basic in prose', () => {
    expect(reasons(`Basic ${btoa('user:password')}`)).toEqual(['basic']);
    expect(reasons('Basic authentication is used')).toEqual([]);
  });

  it('finds a JWT', () => {
    expect(reasons(JWT)).toEqual(['jwt']);
  });

  it('finds well-known key prefixes', () => {
    expect(reasons('sk_live_abcdefghijklmnop')).toEqual(['key-prefix']);
    expect(reasons('AKIAABCDEFGHIJKLMNOP')).toEqual(['key-prefix']);
    expect(reasons('-----BEGIN RSA PRIVATE KEY-----')).toEqual(['key-prefix']);
  });

  it('finds a password in a URL', () => {
    const url = 'https://alice:s3cret@example.com/x';
    expect(reasons(url)).toEqual(['url-userinfo']);
    expect(maskText(url)).toBe(`https://alice:${TOKEN_MASK}@example.com/x`);
  });

  it('finds long high-entropy strings but not UUIDs, words or paths', () => {
    expect(reasons(`key=${RANDOM}`)).toEqual(['high-entropy']);
    expect(reasons('id 123e4567-e89b-12d3-a456-426614174000')).toEqual([]);
    expect(reasons('this-is-a-rather-long-kebab-case-identifier-name')).toEqual([]);
    expect(reasons('https://example.com/repos/owner/project/contents/src/main/index')).toEqual([]);
    expect(reasons('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa1')).toEqual([]);
  });

  it('never reports template references', () => {
    expect(reasons('Bearer {{secret:token}}')).toEqual([]);
    expect(reasons('{{secret:a_very_long_secret_name_that_goes_on_1234567890}}')).toEqual([]);
    expect(reasons('https://{{user}}:{{secret:pw}}@example.com')).toEqual([]);
  });
});

describe('scanTemplate', () => {
  it('names where each finding is', () => {
    const findings = scanTemplate(
      template({
        url: `https://example.com/?k=${RANDOM}`,
        params: [{ name: 'token', value: JWT, enabled: true }],
        headers: [{ name: 'Authorization', value: 'Bearer abcdef123456', enabled: true }],
        pathParams: [{ name: 'id', value: '42' }],
        body: {
          kind: 'form',
          fields: [{ name: 'key', value: 'sk_test_abcdefghijklmn', enabled: true }],
        },
      }),
    );
    expect(findings).toEqual([
      { where: 'url', name: null, reason: 'high-entropy' },
      { where: 'param', name: 'token', reason: 'jwt' },
      { where: 'header', name: 'Authorization', reason: 'bearer' },
      { where: 'formField', name: 'key', reason: 'key-prefix' },
    ]);
  });

  it('scans body text', () => {
    expect(scanTemplate(template({ body: { kind: 'json', text: `{"t":"${JWT}"}` } }))).toEqual([
      { where: 'body', name: null, reason: 'jwt' },
    ]);
  });

  it('finds nothing in a template that only references secrets', () => {
    expect(
      scanTemplate(
        template({
          headers: [{ name: 'Authorization', value: 'Bearer {{secret:token}}', enabled: true }],
          auth: { kind: 'bearer', tokenSecret: 'token' },
        }),
      ),
    ).toEqual([]);
  });
});

describe('scanEnvironments', () => {
  it('reports plain variables that look like tokens', () => {
    expect(
      scanEnvironments({
        version: 1,
        environments: [
          {
            id: 'dev',
            name: 'Dev',
            variables: [
              { name: 'base', value: 'https://dev.example.com' },
              { name: 'key', value: JWT },
            ],
            secrets: ['token'],
          },
        ],
      }),
    ).toEqual([{ where: 'variable', name: 'key', reason: 'jwt' }]);
  });
});

describe('maskTemplate', () => {
  it('masks token-like parts and keeps the rest', () => {
    const masked = maskTemplate(
      template({
        url: `https://example.com/items?key=${RANDOM}&page=2`,
        headers: [{ name: 'Authorization', value: `Bearer ${JWT}`, enabled: true }],
        body: { kind: 'raw', text: `token=${JWT}`, contentType: 'text/plain' },
      }),
    );
    expect(masked.url).toBe(`https://example.com/items?key=${TOKEN_MASK}&page=2`);
    expect(masked.headers[0]?.value).toBe(`Bearer ${TOKEN_MASK}`);
    expect(masked.body).toEqual({
      kind: 'raw',
      text: `token=${TOKEN_MASK}`,
      contentType: 'text/plain',
    });
    expect(JSON.stringify(masked)).not.toContain(JWT);
  });
});

describe('escapeTemplateText', () => {
  it('puts a backslash before every {{', () => {
    expect(escapeTemplateText('a {{secret:x}} b {{y}}')).toBe('a \\{{secret:x}} b \\{{y}}');
  });
});
