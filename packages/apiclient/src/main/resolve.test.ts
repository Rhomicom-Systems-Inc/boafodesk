import { describe, expect, it } from 'vitest';
import { buildCurl, shellQuote } from './curl';
import { Redactor } from './redact';
import {
  resolveTemplate,
  templateReferences,
  type Lookup,
  type Resolved,
  type ResolveValues,
} from './resolve';
import { template } from './test-support';

const values = (
  variables: Record<string, string>,
  secrets: Record<string, string>,
  locked = false,
): ResolveValues => ({
  variable: (name): Lookup => {
    const value = variables[name];
    return value === undefined
      ? { ok: false, secret: false, vaultLocked: false }
      : { ok: true, value, secret: null };
  },
  secret: (name): Lookup => {
    const value = secrets[name];
    if (value === undefined) return { ok: false, secret: true, vaultLocked: locked };
    return { ok: true, value, secret: { name, key: `api:k:${name}`, value } };
  },
});

const resolved = (result: ReturnType<typeof resolveTemplate>): Resolved => {
  if (!result.ok) throw new Error(`Not resolved: ${JSON.stringify(result.error)}`);
  return result.resolved;
};

describe('resolveTemplate', () => {
  it('substitutes variables and secrets once, never again inside a value', () => {
    const result = resolved(
      resolveTemplate(
        template({
          url: '{{base}}/items',
          headers: [{ name: 'X-Note', value: '{{note}}', enabled: true }],
        }),
        values({ base: 'https://api.example.com', note: '{{secret:token}}' }, { token: 'T0K' }),
      ),
    );
    expect(result.request.url).toBe('https://api.example.com/items');
    expect(result.request.headers).toEqual([
      { name: 'X-Note', value: '{{secret:token}}', secret: false },
    ]);
    expect(result.secrets).toEqual([]);
  });

  it('keeps escaped braces as text and drops the backslash', () => {
    const result = resolved(
      resolveTemplate(
        template({ body: { kind: 'raw', text: 'a \\{{secret:token}} b', contentType: '' } }),
        values({}, {}),
      ),
    );
    expect(result.request.body).toBe('a {{secret:token}} b');
    expect(result.secrets).toEqual([]);
  });

  it('marks every header a secret went into', () => {
    const result = resolved(
      resolveTemplate(
        template({
          headers: [
            { name: 'X-Key', value: 'k={{secret:key}}', enabled: true },
            { name: 'X-Plain', value: '{{v}}', enabled: true },
            { name: 'X-Off', value: '{{secret:missing}}', enabled: false },
          ],
        }),
        values({ v: '1' }, { key: 'K1' }),
      ),
    );
    expect(result.request.headers).toEqual([
      { name: 'X-Key', value: 'k=K1', secret: true },
      { name: 'X-Plain', value: '1', secret: false },
    ]);
    expect(result.secrets.map((secret) => secret.name)).toEqual(['key']);
  });

  it('builds auth headers and marks them secret', () => {
    const basic = resolved(
      resolveTemplate(
        template({
          auth: { kind: 'basic', username: '{{user}}', passwordSecret: 'pw' },
          headers: [{ name: 'authorization', value: 'typed', enabled: true }],
        }),
        values({ user: 'alice' }, { pw: 'p:w' }),
      ),
    );
    expect(basic.request.headers).toEqual([
      { name: 'Authorization', value: `Basic ${btoa('alice:p:w')}`, secret: true },
    ]);
    expect(basic.basic?.username).toBe('alice');

    const bearer = resolved(
      resolveTemplate(
        template({ auth: { kind: 'bearer', tokenSecret: 't' } }),
        values({}, { t: 'abc' }),
      ),
    );
    expect(bearer.request.headers).toEqual([
      { name: 'Authorization', value: 'Bearer abc', secret: true },
    ]);

    const query = resolved(
      resolveTemplate(
        template({ auth: { kind: 'apiKey', name: 'api_key', in: 'query', valueSecret: 'k' } }),
        values({}, { k: 'a b' }),
      ),
    );
    expect(query.request.url).toBe('https://api.example.com/items?api_key=a+b');
    expect(query.secrets.map((secret) => secret.name)).toEqual(['k']);
  });

  it('fills path parameters percent-encoded, in the path only', () => {
    const result = resolved(
      resolveTemplate(
        template({
          url: 'https://api.example.com/pets/{petId}/x?q={petId}',
          pathParams: [{ name: 'petId', value: '{{id}}' }],
        }),
        values({ id: 'a/b c' }, {}),
      ),
    );
    expect(result.request.url).toBe('https://api.example.com/pets/a%2Fb%20c/x?q={petId}');
  });

  it('adds enabled query parameters and form bodies', () => {
    const result = resolved(
      resolveTemplate(
        template({
          method: 'POST',
          params: [
            { name: 'a', value: '1 2', enabled: true },
            { name: 'b', value: 'x', enabled: false },
          ],
          body: { kind: 'form', fields: [{ name: 'f', value: '{{v}}&', enabled: true }] },
        }),
        values({ v: 'z' }, {}),
      ),
    );
    expect(result.request.url).toBe('https://api.example.com/items?a=1+2');
    expect(result.request.body).toBe('f=z%26');
    expect(result.request.headers).toEqual([
      { name: 'Content-Type', value: 'application/x-www-form-urlencoded', secret: false },
    ]);
  });

  it('sets JSON content type unless a header sets one', () => {
    const typed = resolved(
      resolveTemplate(
        template({
          method: 'POST',
          body: { kind: 'json', text: '{}' },
          headers: [{ name: 'content-type', value: 'application/vnd.x+json', enabled: true }],
        }),
        values({}, {}),
      ),
    );
    expect(typed.request.headers).toEqual([
      { name: 'content-type', value: 'application/vnd.x+json', secret: false },
    ]);
  });

  it('fails on an unresolved variable or secret before anything else', () => {
    expect(resolveTemplate(template({ url: '{{base}}/x' }), values({}, {}))).toEqual({
      ok: false,
      error: { code: 'unresolved-variable', name: 'base', secret: false, vaultLocked: false },
    });
    expect(
      resolveTemplate(
        template({ auth: { kind: 'bearer', tokenSecret: 't' } }),
        values({}, {}, true),
      ),
    ).toEqual({
      ok: false,
      error: { code: 'unresolved-variable', name: 't', secret: true, vaultLocked: true },
    });
  });

  it('parses the URL after substitution and allows only http and https', () => {
    expect(
      resolveTemplate(template({ url: '{{u}}' }), values({ u: 'file:///etc/passwd' }, {})),
    ).toEqual({
      ok: false,
      error: { code: 'invalid-url', message: 'Only http and https URLs work.' },
    });
    expect(resolveTemplate(template({ url: 'not a url' }), values({}, {}))).toMatchObject({
      ok: false,
      error: { code: 'invalid-url' },
    });
  });

  it('refuses forbidden headers and CR or LF', () => {
    expect(
      resolveTemplate(
        template({ headers: [{ name: 'Host', value: 'x', enabled: true }] }),
        values({}, {}),
      ),
    ).toEqual({
      ok: false,
      error: { code: 'forbidden-header', name: 'Host', reason: 'forbidden' },
    });
    expect(
      resolveTemplate(
        template({ headers: [{ name: 'X-A', value: '{{v}}', enabled: true }] }),
        values({ v: 'a\r\nX-Injected: 1' }, {}),
      ),
    ).toEqual({ ok: false, error: { code: 'forbidden-header', name: 'X-A', reason: 'invalid' } });
    expect(
      resolveTemplate(
        template({ headers: [{ name: 'Bad Name', value: 'x', enabled: true }] }),
        values({}, {}),
      ),
    ).toMatchObject({ ok: false, error: { reason: 'invalid' } });
    expect(
      resolveTemplate(
        template({ auth: { kind: 'apiKey', name: 'Referer', in: 'header', valueSecret: 'k' } }),
        values({}, { k: 'v' }),
      ),
    ).toMatchObject({ ok: false, error: { code: 'forbidden-header', reason: 'forbidden' } });
  });

  it('lists the references a template needs', () => {
    const refs = templateReferences(
      template({
        url: '{{base}}/{{secret:path}}',
        headers: [{ name: 'X', value: '{{off}}', enabled: false }],
        auth: { kind: 'basic', username: '{{user}}', passwordSecret: 'pw' },
      }),
    );
    expect([...refs.variables].sort()).toEqual(['base', 'user']);
    expect([...refs.secrets].sort()).toEqual(['path', 'pw']);
  });
});

describe('Redactor', () => {
  const secret = 'p@ss w/rd';
  const redactor = new Redactor({
    secrets: [{ name: 'pw', key: 'k', value: secret }],
    basic: { username: 'alice', password: { name: 'pw', key: 'k', value: secret } },
  });

  it('removes raw, percent-encoded, form-encoded, base64 and Basic forms', () => {
    const forms = [
      secret,
      encodeURIComponent(secret),
      encodeURIComponent(secret).toLowerCase(),
      'p%40ss+w%2Frd',
      Buffer.from(secret).toString('base64'),
      Buffer.from(`alice:${secret}`).toString('base64'),
    ];
    for (const form of forms) {
      const out = redactor.text(`before ${form} after`);
      expect(out).toBe('before <secret:pw> after');
    }
  });

  it('redacts every string in an object and keeps the keys', () => {
    expect(
      redactor.deep({
        code: 'network',
        message: `failed at https://x/?k=${encodeURIComponent(secret)}`,
      }),
    ).toEqual({ code: 'network', message: 'failed at https://x/?k=<secret:pw>' });
  });
});

describe('buildCurl', () => {
  it('writes secrets as <secret:name> and quotes for POSIX shells', () => {
    const result = buildCurl(
      template({
        method: 'POST',
        url: 'https://api.example.com/items?key={{secret:key}}',
        headers: [{ name: 'X-Quote', value: "it's", enabled: true }],
        body: { kind: 'json', text: '{"a":"{{secret:key}}"}' },
        auth: { kind: 'bearer', tokenSecret: 'token' },
      }),
      values({}, { key: 'KEYVALUE', token: 'TOKENVALUE' }),
    );
    expect(result).toEqual({
      ok: true,
      text:
        "curl -X POST 'https://api.example.com/items?key=<secret:key>' " +
        `-H 'X-Quote: it'\\''s' -H 'Authorization: Bearer <secret:token>' ` +
        `-H 'Content-Type: application/json' --data-raw '{"a":"<secret:key>"}'`,
    });
    expect(JSON.stringify(result)).not.toContain('VALUE');
  });

  it('uses -u for Basic auth', () => {
    const result = buildCurl(
      template({ auth: { kind: 'basic', username: 'alice', passwordSecret: 'pw' } }),
      values({}, { pw: 'hunter2' }),
    );
    expect(result).toEqual({
      ok: true,
      text: "curl 'https://api.example.com/items' -u 'alice:<secret:pw>'",
    });
  });

  it('fails like a send when a secret is missing', () => {
    expect(
      buildCurl(template({ auth: { kind: 'bearer', tokenSecret: 'x' } }), values({}, {})),
    ).toMatchObject({ ok: false, error: { code: 'unresolved-variable', name: 'x' } });
  });

  it('quotes shell metacharacters', () => {
    expect(shellQuote("a'b $(x) `y`")).toBe("'a'\\''b $(x) `y`'");
  });
});
