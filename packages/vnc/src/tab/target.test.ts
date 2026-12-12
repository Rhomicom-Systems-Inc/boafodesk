import { describe, expect, it } from 'vitest';
import type { VncProfile } from '@boafodesk/contracts';
import { checkTarget, parseRoute, routeOf, routeValue, targetLabel } from './target';

const profile: VncProfile = {
  id: 'p1',
  name: 'Office',
  folder: '',
  host: '10.0.0.7',
  port: 5900,
  route: { kind: 'ssh', sshProfileId: 's1' },
  hasPassword: false,
};

describe('checkTarget', () => {
  it('accepts a host with the default port', () => {
    expect(checkTarget({ host: ' pc.local ', port: '', route: 'direct' })).toEqual({
      ok: true,
      target: { host: 'pc.local', port: 5900, route: { kind: 'direct' } },
    });
  });

  it('accepts a route through SSH', () => {
    expect(checkTarget({ host: '127.0.0.1', port: '5901', route: 'ssh:abc' })).toEqual({
      ok: true,
      target: { host: '127.0.0.1', port: 5901, route: { kind: 'ssh', sshProfileId: 'abc' } },
    });
  });

  it.each(['', 'two words', 'tab\there'])('rejects the host %j', (host) => {
    expect(checkTarget({ host, port: '5900', route: 'direct' })).toEqual({
      ok: false,
      error: 'host',
    });
  });

  it.each(['0', '65536', '59x0', '-1', '5900.5'])('rejects the port %j', (port) => {
    expect(checkTarget({ host: 'pc', port, route: 'direct' })).toEqual({
      ok: false,
      error: 'port',
    });
  });

  it('rejects an unknown route', () => {
    expect(checkTarget({ host: 'pc', port: '', route: 'ssh:' })).toEqual({
      ok: false,
      error: 'route',
    });
  });
});

describe('routes', () => {
  it('converts between the select value and the route', () => {
    expect(parseRoute('direct')).toEqual({ kind: 'direct' });
    expect(routeValue({ kind: 'ssh', sshProfileId: 'x' })).toBe('ssh:x');
    expect(parseRoute(routeValue({ kind: 'ssh', sshProfileId: 'x' }))).toEqual({
      kind: 'ssh',
      sshProfileId: 'x',
    });
  });

  it('finds the route of a saved profile or a quick target', () => {
    expect(routeOf({ profileId: 'p1' }, [profile])).toEqual(profile.route);
    expect(routeOf({ profileId: 'gone' }, [profile])).toBeNull();
    expect(routeOf({ host: 'h', port: 5900, route: { kind: 'direct' } }, [])).toEqual({
      kind: 'direct',
    });
  });

  it('labels a target', () => {
    expect(targetLabel({ profileId: 'p1' }, [profile])).toBe('Office');
    expect(targetLabel({ host: 'h', port: 5902, route: { kind: 'direct' } }, [])).toBe('h:5902');
  });
});
