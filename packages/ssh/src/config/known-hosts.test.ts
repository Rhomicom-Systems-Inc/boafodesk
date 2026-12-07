import { createHash, generateKeyPairSync } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { fingerprint, formatKnownHostsLine, parseKnownHosts, removeKnownHost } from './index';

/** An SSH wire-format string: 32-bit length, then the bytes. */
function sshString(data: Buffer | string): Buffer {
  const bytes = typeof data === 'string' ? Buffer.from(data) : data;
  const length = Buffer.alloc(4);
  length.writeUInt32BE(bytes.length);
  return Buffer.concat([length, bytes]);
}

function blob(type: string, ...parts: Buffer[]): Buffer {
  return Buffer.concat([sshString(type), ...parts.map((part) => sshString(part))]);
}

const filled = (length: number, start: number) =>
  Buffer.from(Array.from({ length }, (_, i) => (start + i) % 256));

/** Ed25519 public key 00 01 02 ... 1f. */
const KEY_A = blob('ssh-ed25519', filled(32, 0));
const KEY_B = blob('ssh-ed25519', filled(32, 100));
const KEY_ECDSA = blob('ecdsa-sha2-nistp256', Buffer.from('nistp256'), filled(65, 7));
const KEY_RSA = blob('ssh-rsa', Buffer.from([1, 0, 1]), filled(257, 3));
const CERT = blob('ssh-ed25519-cert-v01@openssh.com', filled(32, 1), filled(32, 50));

const b64 = (key: Buffer) => key.toString('base64');
const line = (hosts: string, key: Buffer, type = 'ssh-ed25519') => `${hosts} ${type} ${b64(key)}`;

/** Produced by `ssh-keygen -H` from "host.example.test" and "[host.example.test]:2222" lines for KEY_A. */
const HASHED_22 = '|1|wfY3lkwOQUd8h+gY9KMBstUDKAg=|LLllTwP/FPtnWGn6DdqYf5eklQ0=';
const HASHED_2222 = '|1|PHzOIPNg4MTNnhT7n/xSxjvMQd8=|UeMFNttzQVO9qtqtt8GLfJp1vkU=';

function check(text: string, host: string, port: number, key: Buffer, keyType = 'ssh-ed25519') {
  return parseKnownHosts([{ path: '/kh', text }]).check(host, port, keyType, key);
}

describe('fingerprint', () => {
  it('matches the value ssh-keygen -lf prints for a fixed key', () => {
    expect(fingerprint(KEY_A)).toBe('SHA256:ZkAslGjFiUHdGf/WUL8rQvkib4PTvQatUV0OUQSncCA');
  });

  it('matches an independent SHA-256 of a generated key', () => {
    const { publicKey } = generateKeyPairSync('ed25519');
    const raw = Buffer.from(publicKey.export({ format: 'jwk' }).x as string, 'base64url');
    const key = blob('ssh-ed25519', raw);
    const expected = createHash('sha256').update(key).digest('base64').replace(/=+$/, '');
    expect(fingerprint(key)).toBe(`SHA256:${expected}`);
    expect(fingerprint(key)).not.toContain('=');
  });
});

describe('parseKnownHosts', () => {
  it('matches plain names and comma lists, ignoring case', () => {
    const text = line('alpha.test,beta.test,10.0.0.1', KEY_A);
    expect(check(text, 'beta.test', 22, KEY_A)).toEqual({ result: 'match' });
    expect(check(text, 'ALPHA.test', 22, KEY_A)).toEqual({ result: 'match' });
    expect(check(text, '10.0.0.1', 22, KEY_A)).toEqual({ result: 'match' });
    expect(check(text, 'gamma.test', 22, KEY_A)).toEqual({ result: 'unknown' });
  });

  it('uses [host]:port for ports other than 22', () => {
    const text = [line('[alpha.test]:2222', KEY_A), line('beta.test', KEY_A)].join('\n');
    expect(check(text, 'alpha.test', 2222, KEY_A)).toEqual({ result: 'match' });
    expect(check(text, 'alpha.test', 22, KEY_A)).toEqual({ result: 'unknown' });
    expect(check(text, 'beta.test', 2222, KEY_A)).toEqual({ result: 'unknown' });
  });

  it('matches wildcard and negated patterns', () => {
    const text = line('*.example.test,!secret.example.test,host-?', KEY_A);
    expect(check(text, 'web.example.test', 22, KEY_A).result).toBe('match');
    expect(check(text, 'host-7', 22, KEY_A).result).toBe('match');
    expect(check(text, 'host-77', 22, KEY_A).result).toBe('unknown');
    expect(check(text, 'secret.example.test', 22, KEY_A).result).toBe('unknown');
  });

  it('matches hashed hosts for port 22 and 2222', () => {
    const text = [line(HASHED_22, KEY_A), line(HASHED_2222, KEY_B)].join('\n');
    expect(check(text, 'host.example.test', 22, KEY_A)).toEqual({ result: 'match' });
    expect(check(text, 'host.example.test', 2222, KEY_B)).toEqual({ result: 'match' });
    expect(check(text, 'host.example.test', 2200, KEY_A)).toEqual({ result: 'unknown' });
    expect(check(text, 'other.example.test', 22, KEY_A)).toEqual({ result: 'unknown' });
  });

  it('reports a changed key of the same type with the file, line and old fingerprint', () => {
    const text = ['# header', '', line('alpha.test', KEY_A)].join('\n');
    expect(check(text, 'alpha.test', 22, KEY_B)).toEqual({
      result: 'changed',
      file: '/kh',
      line: 3,
      knownFingerprint: fingerprint(KEY_A),
    });
  });

  it('reports changed with no fingerprint when only other key types are known', () => {
    const text = line('alpha.test', KEY_ECDSA, 'ecdsa-sha2-nistp256');
    expect(check(text, 'alpha.test', 22, KEY_A)).toEqual({
      result: 'changed',
      file: '/kh',
      line: 1,
      knownFingerprint: null,
    });
  });

  it('accepts any matching line when several keys of one type are listed', () => {
    const text = [line('alpha.test', KEY_B), line('alpha.test', KEY_A)].join('\n');
    expect(check(text, 'alpha.test', 22, KEY_A).result).toBe('match');
  });

  it('lets @revoked win over a matching line in any file', () => {
    const kentedesk = { path: '/app/known_hosts', text: line('alpha.test', KEY_A) };
    const user = {
      path: '/home/ada/.ssh/known_hosts',
      text: `# comment\n@revoked unrelated.test ssh-ed25519 ${b64(KEY_A)}`,
    };
    expect(
      parseKnownHosts([kentedesk, user]).check('alpha.test', 22, 'ssh-ed25519', KEY_A),
    ).toEqual({
      result: 'revoked',
      file: '/home/ada/.ssh/known_hosts',
      line: 2,
      knownFingerprint: fingerprint(KEY_A),
    });
    expect(parseKnownHosts([user]).check('new.test', 22, 'ssh-ed25519', KEY_A).result).toBe(
      'revoked',
    );
  });

  it('never matches a plain key against @cert-authority', () => {
    const text = `@cert-authority *.example.test ssh-ed25519 ${b64(KEY_A)}`;
    expect(check(text, 'web.example.test', 22, KEY_A)).toEqual({ result: 'unknown' });
    expect(check(text, 'web.example.test', 22, KEY_B)).toEqual({ result: 'unknown' });
  });

  it('does not accept a certificate through @cert-authority', () => {
    const text = `@cert-authority *.example.test ssh-ed25519 ${b64(KEY_A)}`;
    const result = check(text, 'web.example.test', 22, CERT, 'ssh-ed25519-cert-v01@openssh.com');
    expect(result.result).toBe('unknown');
  });

  it('compares by the type inside the key blob', () => {
    const text = line('alpha.test', KEY_RSA, 'ssh-rsa');
    expect(check(text, 'alpha.test', 22, KEY_RSA, 'rsa-sha2-512')).toEqual({ result: 'match' });
  });

  it('skips malformed lines and keeps line numbers', () => {
    const text = [
      'only-two-fields ssh-ed25519',
      '@bogus alpha.test ssh-ed25519 AAAA',
      `alpha.test ssh-ed25519 not*base64`,
      `alpha.test ssh-rsa ${b64(KEY_A)}`,
      `|1|short|hash ssh-ed25519 ${b64(KEY_A)}`,
      'alpha.test 2048 65537 1234567',
      '   ',
      line('alpha.test', KEY_B),
    ].join('\r\n');
    expect(check(text, 'alpha.test', 22, KEY_A)).toEqual({
      result: 'changed',
      file: '/kh',
      line: 8,
      knownFingerprint: fingerprint(KEY_B),
    });
  });

  it('reports unknown with no files', () => {
    expect(parseKnownHosts([]).check('alpha.test', 22, 'ssh-ed25519', KEY_A).result).toBe(
      'unknown',
    );
  });
});

describe('formatKnownHostsLine', () => {
  it('writes a hashed line that matches the host and port', () => {
    for (const port of [22, 2222]) {
      const text = formatKnownHostsLine('Host.Example.Test', port, 'ssh-ed25519', KEY_A);
      expect(text).toMatch(/^\|1\|[A-Za-z0-9+/]{27}=\|[A-Za-z0-9+/]{27}= ssh-ed25519 \S+\n$/);
      expect(text).not.toContain('example');
      const hosts = parseKnownHosts([{ path: '/kh', text }]);
      expect(hosts.check('host.example.test', port, 'ssh-ed25519', KEY_A).result).toBe('match');
      expect(
        hosts.check('host.example.test', port === 22 ? 2222 : 22, 'ssh-ed25519', KEY_A).result,
      ).toBe('unknown');
    }
  });

  it('uses a new salt each time', () => {
    const first = formatKnownHostsLine('a.test', 22, 'ssh-ed25519', KEY_A);
    const second = formatKnownHostsLine('a.test', 22, 'ssh-ed25519', KEY_A);
    expect(first).not.toBe(second);
  });

  it('writes the key type from the blob', () => {
    expect(formatKnownHostsLine('a.test', 22, 'rsa-sha2-256', KEY_RSA)).toContain(' ssh-rsa ');
  });
});

describe('removeKnownHost', () => {
  it('removes hashed and plain lines and leaves the rest byte for byte', () => {
    const keep = [
      '# my hosts\r\n',
      line('other.test', KEY_A) + '\r\n',
      line('*.example.test', KEY_A) + '\n',
      `@revoked host.example.test ssh-ed25519 ${b64(KEY_B)}\n`,
      line('[host.example.test]:2222', KEY_A) + '\n',
      '\n',
    ];
    const drop = [
      line(HASHED_22, KEY_A) + '\n',
      line('alpha.test,HOST.example.test', KEY_A) + '\r\n',
      line('host.example.test', KEY_B),
    ];
    const text = [
      keep[0],
      drop[0],
      keep[1],
      keep[2],
      drop[1],
      keep[3],
      keep[4],
      keep[5],
      drop[2],
    ].join('');
    const result = removeKnownHost(text, 'host.example.test', 22);
    expect(result.removed).toBe(3);
    expect(result.text).toBe(keep.join(''));
  });

  it('removes a line written by formatKnownHostsLine and nothing else', () => {
    const original = `${line('other.test', KEY_A)}\n${line(HASHED_2222, KEY_A)}\n`;
    const added = original + formatKnownHostsLine('new.test', 2022, 'ssh-ed25519', KEY_B);
    expect(
      parseKnownHosts([{ path: '/kh', text: added }]).check('new.test', 2022, 'ssh-ed25519', KEY_B)
        .result,
    ).toBe('match');
    expect(removeKnownHost(added, 'new.test', 2022)).toEqual({ text: original, removed: 1 });
    expect(removeKnownHost(original, 'host.example.test', 2222)).toEqual({
      text: `${line('other.test', KEY_A)}\n`,
      removed: 1,
    });
  });

  it('returns the text unchanged when nothing matches', () => {
    const text = `${line('other.test', KEY_A)}\n# end`;
    expect(removeKnownHost(text, 'missing.test', 22)).toEqual({ text, removed: 0 });
  });
});
