/**
 * Removes the ways a worker can open a network connection or start another
 * worker. The parser never needs them. This is defense in depth: the parser
 * is the main guard because it loads nothing. It is not a sandbox, since
 * dynamic import() and eval stay available.
 *
 * tree-worker.ts imports this module first, so it runs before any other code
 * in the worker bundle.
 */
const BLOCKED = [
  'fetch',
  'XMLHttpRequest',
  'importScripts',
  'WebSocket',
  'EventSource',
  'WebTransport',
  'Worker',
  'SharedWorker',
] as const;

function blocked(name: string): () => never {
  return function blockedInTreeWorker(): never {
    throw new Error(`${name} is not available in the tree worker.`);
  };
}

/** Removes each name from `scope` and the prototypes below Object.prototype, then defines a stub. */
export function lockDown(scope: object): void {
  for (const name of BLOCKED) {
    const stub = blocked(name);
    for (
      let target: object | null = scope;
      target !== null && target !== Object.prototype;
      target = Object.getPrototypeOf(target) as object | null
    ) {
      const descriptor = Object.getOwnPropertyDescriptor(target, name);
      if (descriptor === undefined) continue;
      if (descriptor.configurable) {
        Reflect.deleteProperty(target, name);
      } else if (descriptor.writable) {
        Reflect.set(target, name, stub);
      }
    }
    Object.defineProperty(scope, name, {
      value: stub,
      writable: false,
      configurable: false,
      enumerable: false,
    });
  }
}

lockDown(globalThis);
