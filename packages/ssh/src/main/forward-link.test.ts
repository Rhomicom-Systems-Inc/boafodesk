import { describe, expect, it } from 'vitest';
import type { ActiveForward, ForwardSpec } from '@boafodesk/contracts';
import { forwardLink } from './forward-link';

function forward(spec: ForwardSpec, boundPort: number | null = 8080): ActiveForward {
  return { forwardId: 'f1', spec, boundPort, state: 'listening' };
}

const local = (bindHost: string): ForwardSpec => ({
  type: 'local',
  bindHost,
  bindPort: 0,
  destHost: 'db.internal',
  destPort: 80,
});

describe('forwardLink', () => {
  it('offers a loopback web address for a local forward', () => {
    expect(forwardLink(forward(local('127.0.0.1')))).toEqual({
      kind: 'http',
      text: 'http://127.0.0.1:8080/',
    });
    expect(forwardLink(forward(local('0.0.0.0')))?.text).toBe('http://127.0.0.1:8080/');
    expect(forwardLink(forward(local('localhost')))?.text).toBe('http://127.0.0.1:8080/');
    expect(forwardLink(forward(local('::')))?.text).toBe('http://[::1]:8080/');
    expect(forwardLink(forward(local('192.168.1.5')))?.text).toBe('http://192.168.1.5:8080/');
  });

  it('offers the SOCKS address for a dynamic forward', () => {
    expect(
      forwardLink(forward({ type: 'dynamic', bindHost: '127.0.0.1', bindPort: 0 }, 1080)),
    ).toEqual({ kind: 'socks', text: '127.0.0.1:1080' });
  });

  it('offers nothing for a remote forward or one that is not listening', () => {
    expect(
      forwardLink(
        forward({
          type: 'remote',
          bindHost: '127.0.0.1',
          bindPort: 9000,
          destHost: 'h',
          destPort: 80,
        }),
      ),
    ).toBeNull();
    expect(forwardLink({ ...forward(local('127.0.0.1')), state: 'error' })).toBeNull();
    expect(forwardLink(forward(local('127.0.0.1'), null))).toBeNull();
  });
});
