// @vitest-environment jsdom
import { TREE_VIEW_MAX_BYTES } from '@boafodesk/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createFakeApi, createFakeContext } from '../media/test-helpers';
import type { ParseRequest, TreeParseJob } from './tree-client';
import { createTreeTabKind, type TreeTabInstance } from './tree-tab';
import { createWorkerHandler, type WorkerResponse } from './tree-worker-core';

vi.mock('./tree-client', () => ({
  createWorkerJob: () => {
    throw new Error('The tests give the tab their own jobs.');
  },
}));

const enc = (text: string): Uint8Array => new TextEncoder().encode(text);

/** Runs the worker's code in this thread, so no real worker is needed. */
function inProcessJob(size: number): TreeParseJob {
  let answer: WorkerResponse | null = null;
  const handle = createWorkerHandler((message) => {
    answer = message;
  });
  handle({ type: 'begin', size });
  return {
    push: (data) => handle({ type: 'chunk', data }),
    parse: (request: ParseRequest) => {
      handle({ type: 'parse', ...request });
      const response = answer as WorkerResponse | null;
      if (response === null) return Promise.reject(new Error('No answer'));
      return response.type === 'result'
        ? Promise.resolve(response.result)
        : Promise.reject(new Error(response.message));
    },
    cancel: () => undefined,
  };
}

function setup(path: string, files: { text: string }) {
  const fake = createFakeApi({
    'viewer:bytes:read': (request) => {
      const { offset, length } = request as { offset: number; length: number };
      const all = enc(files.text);
      return {
        ok: true,
        data: all.slice(offset, offset + length),
        size: all.length,
        mtimeMs: 1,
      };
    },
  });
  const openFile = vi.fn().mockResolvedValue(undefined);
  const ctx = createFakeContext({ openFile });
  const kind = createTreeTabKind({ api: () => fake.api, createJob: inProcessJob });
  const host = document.createElement('div');
  document.body.append(host);
  const instance = kind.render(host, kind.create({ path }), ctx.context) as TreeTabInstance;
  return { fake, ctx, openFile, host, instance, kind };
}

const rows = (host: HTMLElement): string[] =>
  Array.from(host.querySelectorAll('[role="treeitem"]')).map((row) => row.textContent ?? '');

afterEach(() => {
  document.body.textContent = '';
});

describe('tree tab', () => {
  it('shows a JSON file as a tree with an accessible role', async () => {
    const { host, instance, ctx } = setup('/data/a.json', { text: '{"name":"x","list":[1,2]}' });
    await instance.ready;
    const tree = host.querySelector('[role="tree"]');
    expect(tree).not.toBeNull();
    expect(rows(host).join('|')).toContain('name');
    expect(host.textContent).toContain('5 nodes');
    expect(ctx.titles).toContain('a.json (tree)');
  });

  it('shows a number as written', async () => {
    const { host, instance } = setup('/data/n.json', { text: '{"big":12345678901234567890}' });
    await instance.ready;
    expect(host.textContent).toContain('12345678901234567890');
  });

  it('shows a saved change after the file watch fires', async () => {
    const files = { text: '{"a":1}' };
    const { host, instance, fake } = setup('/data/a.json', files);
    await instance.ready;
    files.text = '{"a":1,"added":true}';
    fake.emit('file:changed', { path: '/data/a.json', change: 'modified' } as never);
    await instance.settled();
    expect(host.textContent).toContain('added');
  });

  it('lists errors with Go to source that opens the code editor at the line', async () => {
    const { host, instance, openFile } = setup('/data/bad.json', {
      text: '{\n  // note\n  "a": 1,\n}',
    });
    await instance.ready;
    const issues = host.querySelector('.kd-tree-issues') as HTMLElement;
    expect(issues.hidden).toBe(false);
    const go = issues.querySelector('button') as HTMLButtonElement;
    go.click();
    expect(openFile).toHaveBeenCalledWith(
      '/data/bad.json',
      expect.objectContaining({ kindId: 'code', location: expect.objectContaining({ line: 2 }) }),
    );
  });

  it('lists errors and no tree for XML that is not well formed', async () => {
    const { host, instance } = setup('/data/bad.xml', { text: '<a>\n<b></c>\n</a>' });
    await instance.ready;
    expect(host.querySelector('[role="tree"]')).toBeNull();
    expect(host.querySelectorAll('.kd-tree-issue-error').length).toBeGreaterThan(0);
  });

  it('says a file with too many bytes is too large', async () => {
    const fake = createFakeApi({
      'viewer:bytes:read': () => ({
        ok: true,
        data: new Uint8Array(0),
        size: TREE_VIEW_MAX_BYTES + 1,
        mtimeMs: 1,
      }),
    });
    const ctx = createFakeContext();
    const kind = createTreeTabKind({ api: () => fake.api, createJob: inProcessJob });
    const host = document.createElement('div');
    const instance = kind.render(
      host,
      kind.create({ path: '/big.json' }),
      ctx.context,
    ) as TreeTabInstance;
    await instance.ready;
    expect(host.textContent).toContain('too large for the tree');
  });

  it('says the file is gone when it is missing', async () => {
    const fake = createFakeApi({ 'viewer:bytes:read': () => ({ ok: false, reason: 'missing' }) });
    const ctx = createFakeContext();
    const kind = createTreeTabKind({ api: () => fake.api, createJob: inProcessJob });
    const host = document.createElement('div');
    const instance = kind.render(
      host,
      kind.create({ path: '/gone.json' }),
      ctx.context,
    ) as TreeTabInstance;
    await instance.ready;
    expect(host.textContent).toContain('no longer there');
  });

  it('saves expanded nodes and the selection as paths and restores them', async () => {
    const text = '{"outer":{"inner":{"leaf":1}},"other":[{"id":7}]}';
    const first = setup('/data/s.json', { text });
    await first.instance.ready;
    const view = first.instance.view!;
    view.expandAll();
    const inner = view.selectedNode;
    expect(inner).toBe(-1);
    const state = first.instance.serialize();
    expect(state.expanded).toContain('$.outer.inner');
    expect(state.expanded).toContain('$.other[0]');
    first.instance.dispose();

    const kind = first.kind;
    const saved = kind.restore!({ ...state, selected: '$.outer.inner.leaf' });
    const fake = createFakeApi({
      'viewer:bytes:read': () => ({
        ok: true,
        data: enc(text),
        size: enc(text).length,
        mtimeMs: 1,
      }),
    });
    const host = document.createElement('div');
    const again = createTreeTabKind({ api: () => fake.api, createJob: inProcessJob });
    const instance = again.render(host, saved, createFakeContext().context) as TreeTabInstance;
    await instance.ready;
    expect(rows(host).join('|')).toContain('leaf');
    expect(instance.serialize().selected).toBe('$.outer.inner.leaf');
  });

  it('rejects saved state without a path', () => {
    const kind = createTreeTabKind();
    expect(() => kind.restore!({ expanded: [] })).toThrow();
  });
});
