import { describe, expect, it } from 'vitest';
import { BufferStore } from './buffer-store';

describe('BufferStore', () => {
  it('stores, replaces and deletes buffers', () => {
    const store = new BufferStore();
    expect(store.get('b')).toBeNull();
    store.set('b', 'one', true);
    store.set('b', 'two', false);
    expect(store.get('b')).toEqual({ text: 'two', dirty: false });
    expect(store.delete('b')).toBe(true);
    expect(store.size).toBe(0);
  });
});
