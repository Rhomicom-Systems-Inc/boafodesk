import { TREE_VIEW_MAX_BYTES } from '@boafodesk/contracts';
import { describe, expect, it } from 'vitest';
import { decodeBytes, UnsupportedEncodingError } from './decode';
import { chooseFormat } from './tree-format';
import { createTreeState, restoreTreeState } from './tree-state';
import { createWorkerHandler, type WorkerResponse } from './tree-worker-core';

const enc = (text: string): Uint8Array => new TextEncoder().encode(text);

function run(messages: Parameters<ReturnType<typeof createWorkerHandler>>[0][]): WorkerResponse[] {
  const out: WorkerResponse[] = [];
  const handle = createWorkerHandler((message) => out.push(message));
  for (const message of messages) handle(message);
  return out;
}

describe('worker handler', () => {
  it('assembles chunks and answers with a tree', () => {
    const bytes = enc('[1,2,3]');
    const out = run([
      { type: 'begin', size: bytes.length },
      { type: 'chunk', data: bytes.slice(0, 3) },
      { type: 'chunk', data: bytes.slice(3) },
      { type: 'parse', format: 'json', allowComments: false },
    ]);
    expect(out).toHaveLength(1);
    expect(out[0]!.type).toBe('result');
    if (out[0]!.type === 'result') expect(out[0]!.result.model?.count).toBe(5);
  });

  it('fails on a file over the byte limit, a short read and an overlong chunk', () => {
    expect(run([{ type: 'begin', size: TREE_VIEW_MAX_BYTES + 1 }])[0]!.type).toBe('failed');
    expect(
      run([
        { type: 'begin', size: 5 },
        { type: 'chunk', data: enc('ab') },
        { type: 'parse', format: 'json', allowComments: false },
      ])[0]!.type,
    ).toBe('failed');
    expect(
      run([
        { type: 'begin', size: 1 },
        { type: 'chunk', data: enc('abc') },
      ])[0]!.type,
    ).toBe('failed');
  });
});

describe('decodeBytes', () => {
  it('honors a UTF-8 byte order mark and strips it', () => {
    const decoded = decodeBytes(Uint8Array.from([0xef, 0xbb, 0xbf, ...enc('{}')]), 'json');
    expect(decoded.text).toBe('{}');
  });

  it('flags text that is not valid UTF-8 as lossy', () => {
    expect(decodeBytes(Uint8Array.from([0x7b, 0xff, 0x7d]), 'json').lossy).toBe(true);
  });

  it('rejects an unknown declared encoding', () => {
    expect(() => decodeBytes(enc('<?xml version="1.0" encoding="x-nope"?><a/>'), 'xml')).toThrow(
      UnsupportedEncodingError,
    );
  });
});

describe('chooseFormat', () => {
  it('goes by extension, and only jsonc allows comments', () => {
    expect(chooseFormat('/a/x.svg', enc(''))).toEqual({ format: 'xml', allowComments: false });
    expect(chooseFormat('/a/x.jsonc', enc(''))).toEqual({ format: 'json', allowComments: true });
    for (const name of ['x.json', 'x.geojson', 'x.webmanifest', 'x.har']) {
      expect(chooseFormat(`/a/${name}`, enc(''))).toEqual({ format: 'json', allowComments: false });
    }
  });

  it('sniffs an unknown extension', () => {
    expect(chooseFormat('/a/data.dat', enc('  \n<a/>')).format).toBe('xml');
    expect(chooseFormat('/a/data.dat', enc('[1]')).format).toBe('json');
  });
});

describe('tree state', () => {
  it('needs a path and fills defaults', () => {
    expect(createTreeState({ path: '/a.json' })).toEqual({
      path: '/a.json',
      expanded: [],
      selected: null,
      scrollTop: 0,
    });
    expect(() => restoreTreeState({})).toThrow();
  });

  it('survives a round trip', () => {
    const state = { path: '/a.json', expanded: ['$.a'], selected: '$.a.b', scrollTop: 44 };
    expect(restoreTreeState(JSON.parse(JSON.stringify(state)))).toEqual(state);
  });
});
