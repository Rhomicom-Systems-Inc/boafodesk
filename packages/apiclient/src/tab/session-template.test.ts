import { describe, expect, it } from 'vitest';
import { stripTokens } from './session-template';
import { emptyTemplate } from './request-state';

const JWT = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghij';

describe('stripTokens', () => {
  it('removes token-like literals from every plain field and reports where', () => {
    const template = {
      ...emptyTemplate(),
      url: 'https://u:hunter22@api.example.com/x',
      headers: [
        { name: 'Authorization', value: `Bearer ${JWT}`, enabled: true },
        { name: 'X-Trace', value: 'abc', enabled: true },
      ],
      params: [{ name: 'key', value: 'ghp_abcdefghijklmnopqrstuvwxyz0123456789', enabled: true }],
      body: { kind: 'json' as const, text: `{"t":"${JWT}"}` },
    };
    const { template: clean, findings } = stripTokens(template);
    const text = JSON.stringify(clean);
    expect(text).not.toContain('hunter22');
    expect(text).not.toContain(JWT);
    expect(text).not.toContain('ghp_');
    expect(clean.headers[1]?.value).toBe('abc');
    expect(findings.map((f) => f.where).sort()).toEqual(['body', 'header', 'param', 'url']);
  });

  it('keeps variable references and secret names', () => {
    const template = {
      ...emptyTemplate(),
      url: '{{base}}/x',
      headers: [{ name: 'Authorization', value: 'Bearer {{secret:t}}', enabled: true }],
      auth: { kind: 'bearer' as const, tokenSecret: 'auth-token' },
    };
    const { template: clean, findings } = stripTokens(template);
    expect(findings).toEqual([]);
    expect(clean).toEqual(template);
  });
});
