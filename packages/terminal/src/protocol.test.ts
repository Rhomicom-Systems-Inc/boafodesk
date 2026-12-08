import { describe, expect, it } from 'vitest';
import { isHostEvent, isHostRequest } from './protocol';

describe('pty host protocol guards', () => {
  it('accepts well-formed events', () => {
    expect(isHostEvent({ type: 'data', id: 'a', data: 'x' })).toBe(true);
    expect(isHostEvent({ type: 'exit', id: 'a', exitCode: 0 })).toBe(true);
    expect(isHostEvent({ type: 'spawned', id: 'a', pid: 12 })).toBe(true);
    expect(
      isHostEvent({ type: 'foreground', id: 'a', requestId: 'r', busy: true, name: 'vim' }),
    ).toBe(true);
    expect(
      isHostEvent({ type: 'foreground', id: 'a', requestId: 'r', busy: false, name: null }),
    ).toBe(true);
  });

  it('rejects malformed events', () => {
    expect(isHostEvent(null)).toBe(false);
    expect(isHostEvent({ type: 'data', id: 'a' })).toBe(false);
    expect(isHostEvent({ type: 'exit', id: 'a', exitCode: 0, signal: 'x' })).toBe(false);
    expect(isHostEvent({ type: 'other', id: 'a' })).toBe(false);
    expect(isHostEvent({ type: 'foreground', id: 'a', requestId: 'r', busy: 'yes' })).toBe(false);
  });

  it('checks requests', () => {
    expect(isHostRequest({ type: 'shutdown' })).toBe(true);
    expect(isHostRequest({ type: 'resize', id: 'a', cols: 80, rows: 24 })).toBe(true);
    expect(isHostRequest({ type: 'spawn', id: 'a' })).toBe(false);
    expect(isHostRequest({ type: 'foreground', id: 'a', requestId: 'r' })).toBe(true);
    expect(isHostRequest({ type: 'foreground', id: 'a' })).toBe(false);
  });
});
