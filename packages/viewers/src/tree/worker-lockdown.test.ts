import { describe, expect, it } from 'vitest';
import { lockDown } from './worker-lockdown';

describe('worker lockdown', () => {
  it('replaces each network entry point on the scope and its prototypes with a throwing stub', () => {
    const proto = { fetch: () => 'proto fetch', Worker: class {} };
    const scope = Object.create(proto) as Record<string, unknown>;
    scope.fetch = () => 'own fetch';
    scope.XMLHttpRequest = class {};
    scope.importScripts = () => undefined;
    lockDown(scope);

    for (const name of ['fetch', 'XMLHttpRequest', 'importScripts', 'WebSocket', 'Worker']) {
      expect(() => (scope[name] as () => void)()).toThrow(/not available in the tree worker/);
    }
    expect(Object.hasOwn(proto, 'fetch')).toBe(false);
    expect(Object.hasOwn(proto, 'Worker')).toBe(false);
  });

  it('makes the stubs non-writable and non-configurable', () => {
    const scope: Record<string, unknown> = {};
    lockDown(scope);
    const descriptor = Object.getOwnPropertyDescriptor(scope, 'fetch');
    expect(descriptor?.writable).toBe(false);
    expect(descriptor?.configurable).toBe(false);
    expect(() => Object.defineProperty(scope, 'fetch', { value: 1 })).toThrow();
  });
});
