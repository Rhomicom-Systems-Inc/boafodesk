import { describe, expect, it } from 'vitest';
import { BASE_KEY, classifyRef, collectRefs, parsePointer, resolvePointer } from './refs';

describe('classifyRef', () => {
  it('keeps fragments in the same document', () => {
    expect(classifyRef('#/components/schemas/A~1B', BASE_KEY)).toEqual({
      kind: 'document',
      key: BASE_KEY,
      pointer: ['components', 'schemas', 'A/B'],
    });
  });

  it('refuses local files in a spec from a file', () => {
    for (const ref of ['./x.yaml', 'x.yaml#/a', '../a.json', '/etc/passwd', 'file:///etc/passwd']) {
      expect(classifyRef(ref, BASE_KEY)).toEqual({ kind: 'refused', reason: 'file' });
    }
    expect(classifyRef('data:text/plain,x', BASE_KEY)).toEqual({
      kind: 'refused',
      reason: 'scheme',
    });
  });

  it('resolves relative refs against a spec URL but never to a file', () => {
    expect(classifyRef('./x.yaml#/A', 'https://s.example.com/api/spec.yaml')).toEqual({
      kind: 'remote',
      url: 'https://s.example.com/api/x.yaml',
      origin: 'https://s.example.com',
      pointer: ['A'],
    });
    expect(classifyRef('file:///etc/passwd', 'https://s.example.com/spec.yaml')).toEqual({
      kind: 'refused',
      reason: 'file',
    });
    expect(classifyRef('spec.yaml#/B', 'https://s.example.com/spec.yaml')).toEqual({
      kind: 'document',
      key: 'https://s.example.com/spec.yaml',
      pointer: ['B'],
    });
  });

  it('gives a null pointer for anchors', () => {
    expect(parsePointer('anchor')).toBeNull();
    expect(parsePointer('')).toEqual([]);
  });
});

describe('resolvePointer', () => {
  it('follows own properties and array indexes only', () => {
    const doc = { a: [{ b: 1 }] };
    expect(resolvePointer(doc, ['a', '0', 'b'])).toBe(1);
    expect(resolvePointer(doc, ['a', '01'])).toBeUndefined();
    expect(resolvePointer(doc, ['constructor'])).toBeUndefined();
    expect(resolvePointer(doc, ['__proto__'])).toBeUndefined();
  });
});

describe('collectRefs', () => {
  it('skips $refs inside examples and extensions but not properties with those names', () => {
    const refs = collectRefs({
      example: { $ref: 'https://a.example/x' },
      'x-ext': { $ref: 'https://b.example/x' },
      properties: { example: { $ref: '#/p' }, default: { $ref: '#/q' } },
      items: { $ref: '#/r' },
    });
    expect(refs).toEqual([
      { ref: '#/p', at: '/properties/example' },
      { ref: '#/q', at: '/properties/default' },
      { ref: '#/r', at: '/items' },
    ]);
  });
});
