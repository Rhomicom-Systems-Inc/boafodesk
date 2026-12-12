import { describe, expect, it } from 'vitest';
import { createVncTabState, restoreVncTabState } from './tab-state';

describe('VNC tab state', () => {
  it('has defaults', () => {
    expect(createVncTabState()).toEqual({ target: null, scaleToFit: true });
  });

  it('round-trips a quick target and a session id', () => {
    const state = createVncTabState({
      target: { host: '10.0.0.5', port: 5901, route: { kind: 'ssh', sshProfileId: 'p1' } },
      scaleToFit: false,
      sessionId: 's1',
    });
    expect(restoreVncTabState(JSON.parse(JSON.stringify(state)))).toEqual(state);
  });

  it('round-trips a saved profile', () => {
    const state = createVncTabState({ target: { profileId: 'p1' } });
    expect(restoreVncTabState(state)).toEqual(state);
  });

  it('never keeps a password or other unknown fields', () => {
    const restored = restoreVncTabState({
      target: { profileId: 'p1', password: 'secret' },
      password: 'secret',
    });
    expect(JSON.stringify(restored)).not.toContain('secret');
  });

  it('falls back to defaults for state it cannot use', () => {
    expect(restoreVncTabState(null)).toEqual({ target: null, scaleToFit: true });
    expect(restoreVncTabState({ target: 5, scaleToFit: 'x', sessionId: 7 })).toEqual({
      target: null,
      scaleToFit: true,
    });
  });
});
