import { describe, expect, it } from 'vitest';
import { fixture } from './fixture';
import {
  decodePuttyName,
  parsePuttyRegistryOutput,
  parsePuttySessionFile,
  puttySessionsToEntries,
} from './putty';

function one(name: string, fixtureName: string) {
  return puttySessionsToEntries([parsePuttySessionFile(name, fixture(fixtureName))]);
}

describe('PuTTY session files', () => {
  it('reads user@host, port and key file', () => {
    expect(one('Build%20server', 'putty-session-server.txt')).toEqual({
      entries: [
        {
          kind: 'ssh',
          name: 'Build server',
          folder: '',
          host: 'build.example.com',
          port: 2200,
          username: 'deploy',
          identityFile: 'C:\\Users\\me\\keys\\build.ppk',
        },
      ],
      skipped: [],
    });
  });

  it('prefers the UserName field over user@host', () => {
    const entry = one('web', 'putty-session-user-field.txt').entries[0];
    expect(entry).toMatchObject({ host: 'web.example.com', username: 'alice', port: 22 });
    const both = puttySessionsToEntries([
      parsePuttySessionFile('x', 'HostName=bob@h.example.com\nUserName=carol\n'),
    ]);
    expect(both.entries[0]).toMatchObject({ host: 'h.example.com', username: 'carol' });
  });

  it('skips telnet and proxied sessions with a reason', () => {
    expect(one('Router', 'putty-session-telnet.txt').skipped).toEqual([
      { name: 'Router', reason: 'The telnet protocol is not supported.' },
    ]);
    expect(one('Inside', 'putty-session-proxy.txt').skipped).toEqual([
      { name: 'Inside', reason: 'The session uses a proxy, which is not supported.' },
    ]);
  });

  it('skips sessions without a host or with a bad port, and ignores the default template', () => {
    const out = puttySessionsToEntries([
      parsePuttySessionFile('nohost', 'Protocol=ssh\n'),
      parsePuttySessionFile('badport', 'HostName=h\nPortNumber=abc\n'),
      parsePuttySessionFile('Default%20Settings', 'HostName=h\n'),
    ]);
    expect(out.entries).toEqual([]);
    expect(out.skipped.map((s) => s.name)).toEqual(['nohost', 'badport']);
  });

  it('decodes URL-encoded names, including unicode, and survives broken encoding', () => {
    expect(decodePuttyName('My%20Server%20%E6%97%A5%E6%9C%AC')).toBe('My Server 日本');
    expect(decodePuttyName('100%')).toBe('100%');
  });

  it('ignores unknown and malformed lines', () => {
    const session = parsePuttySessionFile('x', '\n=novalue\nnoequals\nHostName=h\nWhatever=1\n');
    expect(puttySessionsToEntries([session]).entries).toHaveLength(1);
  });
});

describe('PuTTY registry output', () => {
  const sessions = parsePuttyRegistryOutput(fixture('putty-registry.txt'));

  it('finds each session key and converts hex numbers', () => {
    expect(sessions.map((s) => s.rawName)).toEqual([
      'Default%20Settings',
      'My%20Server%20%E6%97%A5%E6%9C%AC',
      'Old%20router',
    ]);
    expect(sessions[1]?.fields.get('PortNumber')).toBe('2210');
    expect(sessions[1]?.fields.get('PublicKeyFile')).toBe('C:\\Users\\me\\key.ppk');
  });

  it('turns them into entries and skips the rest', () => {
    const out = puttySessionsToEntries(sessions);
    expect(out.entries).toEqual([
      {
        kind: 'ssh',
        name: 'My Server 日本',
        folder: '',
        host: 'host.example.com',
        port: 2210,
        username: 'admin',
        identityFile: 'C:\\Users\\me\\key.ppk',
      },
    ]);
    expect(out.skipped).toEqual([
      { name: 'Old router', reason: 'The telnet protocol is not supported.' },
    ]);
  });

  it('handles empty and unrelated output', () => {
    expect(parsePuttyRegistryOutput('')).toEqual([]);
    expect(parsePuttyRegistryOutput('ERROR: The system was unable to find the key.')).toEqual([]);
  });

  it('refuses output over 10 MB', () => {
    expect(() => parsePuttyRegistryOutput('a'.repeat(10 * 1024 * 1024 + 1))).toThrow(/10 MB/);
  });
});
