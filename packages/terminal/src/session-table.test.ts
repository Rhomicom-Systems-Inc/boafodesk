import { describe, expect, it } from 'vitest';
import { SessionTable } from './session-table';

describe('SessionTable', () => {
  it('routes output to the window that spawned the session', () => {
    const table = new SessionTable(100);
    table.add('s1', 1);
    expect(table.append('s1', 'hello')).toBe(1);
    expect(table.isAttachedTo('s1', 1)).toBe(true);
  });

  it('moves routing on attach and returns the scrollback', () => {
    const table = new SessionTable(100);
    table.add('s1', 1);
    table.append('s1', 'before ');
    expect(table.attach('s1', 2)).toBe('before ');
    expect(table.isAttachedTo('s1', 1)).toBe(false);
    expect(table.append('s1', 'after')).toBe(2);
    expect(table.attach('s1', 2)).toBe('before after');
  });

  it('returns null for unknown sessions', () => {
    const table = new SessionTable(100);
    expect(table.attach('missing', 1)).toBeNull();
    expect(table.append('missing', 'x')).toBeNull();
    expect(table.isAttachedTo('missing', 1)).toBe(false);
  });

  it('keeps buffering while detached and reattaches later', () => {
    const table = new SessionTable(100);
    table.add('s1', 1);
    table.add('s2', 2);
    expect(table.detachWindow(1)).toEqual(['s1']);
    expect(table.get('s1')?.windowId).toBeNull();
    expect(table.get('s2')?.windowId).toBe(2);
    expect(table.append('s1', 'quiet')).toBeNull();
    expect(table.attach('s1', 3)).toBe('quiet');
  });

  it('bounds scrollback per session', () => {
    const table = new SessionTable(4);
    table.add('s1', 1);
    table.append('s1', 'abcdef');
    expect(table.attach('s1', 1)).toBe('cdef');
  });

  it('rejects duplicate ids and clears everything', () => {
    const table = new SessionTable(10);
    table.add('s1', 1);
    expect(() => table.add('s1', 2)).toThrow();
    table.add('s2', 1);
    expect(table.clear().map((r) => r.id)).toEqual(['s1', 's2']);
    expect(table.size).toBe(0);
  });

  it('removes a session', () => {
    const table = new SessionTable(10);
    table.add('s1', 1);
    expect(table.remove('s1')?.id).toBe('s1');
    expect(table.has('s1')).toBe(false);
  });
});
