import { describe, expect, it } from 'vitest';
import { parseAddress, type ResolvedLink, type SavedSessionRef } from '@boafodesk/contracts';
import { createTransferTabState, restoreTransferTabState } from './tab-state';

function link(text: string, session: SavedSessionRef | null = null): ResolvedLink {
  const parsed = parseAddress(text);
  if (!parsed.ok) throw new Error(parsed.error);
  return { ...parsed, text, session, tunnel: null };
}

describe('transfer tab state from an address', () => {
  it('fills an SFTP target and folder and waits for the user', () => {
    expect(createTransferTabState({ link: link('sftp://me@host:2222/var/log') })).toEqual({
      target: { protocol: 'sftp', target: { host: 'host', port: 2222, username: 'me' } },
      remoteDir: '/var/log',
      confirm: true,
    });
  });

  it('maps ftps:// to explicit TLS and port 990 to implicit', () => {
    expect(createTransferTabState({ link: link('ftps://host') }).target).toEqual({
      protocol: 'ftp',
      target: { host: 'host', port: 21, security: 'explicit' },
    });
    expect(createTransferTabState({ link: link('ftps://host:990') }).target).toEqual({
      protocol: 'ftp',
      target: { host: 'host', port: 990, security: 'implicit' },
    });
    expect(createTransferTabState({ link: link('ftp://host') }).target).toEqual({
      protocol: 'ftp',
      target: { host: 'host', port: 21, security: 'none' },
    });
  });

  it('uses the saved site main matched', () => {
    expect(createTransferTabState({ link: link('ftp://host', { id: 's1', name: 'S' }) })).toEqual({
      target: { protocol: 'ftp', target: { siteId: 's1' } },
    });
  });
});

describe('transfer tab state', () => {
  it('starts empty', () => {
    expect(createTransferTabState()).toEqual({ target: null });
  });

  it('round-trips a saved FTP tab', () => {
    const state = {
      target: { protocol: 'ftp', target: { siteId: 'site1' } },
      connectionId: 'c1',
      localDir: '/home/me',
      remoteDir: '/srv',
    };
    expect(restoreTransferTabState(JSON.parse(JSON.stringify(state)))).toEqual(state);
  });

  it('refuses state it cannot use', () => {
    expect(() => restoreTransferTabState({ target: { protocol: 'gopher' } })).toThrow();
    expect(() =>
      restoreTransferTabState({ target: { protocol: 'sftp', target: { host: '' } } }),
    ).toThrow();
  });
});
