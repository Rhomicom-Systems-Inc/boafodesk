import { describe, expect, it } from 'vitest';
import { describeForward, parseForwardInput } from './forwards';

const base = { bindHost: '', bindPort: '8080', destHost: 'db', destPort: '5432' };

describe('parseForwardInput', () => {
  it('builds a local forward with the default bind host', () => {
    expect(parseForwardInput({ ...base, type: 'local' })).toEqual({
      ok: true,
      spec: {
        type: 'local',
        bindHost: '127.0.0.1',
        bindPort: 8080,
        destHost: 'db',
        destPort: 5432,
      },
    });
  });

  it('allows bind port 0 and ignores the destination of a dynamic forward', () => {
    expect(parseForwardInput({ ...base, type: 'dynamic', bindPort: '0', destPort: 'x' })).toEqual({
      ok: true,
      spec: { type: 'dynamic', bindHost: '127.0.0.1', bindPort: 0 },
    });
  });

  it.each([
    [{ bindPort: '' }, 'forwardBadBindPort'],
    [{ bindPort: '70000' }, 'forwardBadBindPort'],
    [{ destHost: ' ' }, 'forwardBadDestHost'],
    [{ destPort: '0' }, 'forwardBadDestPort'],
    [{ destPort: 'abc' }, 'forwardBadDestPort'],
  ])('rejects %j', (patch, errorKey) => {
    expect(parseForwardInput({ ...base, ...patch, type: 'remote' })).toEqual({
      ok: false,
      errorKey,
    });
  });
});

describe('describeForward', () => {
  const t = (key: string, values?: Record<string, string | number>): string =>
    `${key}:${JSON.stringify(values ?? {})}`;

  it('names bind and destination', () => {
    expect(
      describeForward({ type: 'local', bindHost: 'h', bindPort: 1, destHost: 'd', destPort: 2 }, t),
    ).toBe('forwardLocal:{"bind":"h:1","dest":"d:2"}');
    expect(describeForward({ type: 'dynamic', bindHost: 'h', bindPort: 0 }, t)).toContain(
      'forwardAnyPort',
    );
  });
});
