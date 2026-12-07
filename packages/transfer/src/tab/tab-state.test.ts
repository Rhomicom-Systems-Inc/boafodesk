import { describe, expect, it } from 'vitest';
import { createTransferTabState, restoreTransferTabState } from './tab-state';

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
