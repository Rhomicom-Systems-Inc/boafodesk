import { BYTES_READ_MAX } from '@boafodesk/contracts';
import { describe, expect, it } from 'vitest';
import { createFakeApi } from '../media/test-helpers';
import type { TreeParseJob } from './tree-client';
import { loadTree } from './tree-source';
import { createWorkerHandler, type WorkerResponse } from './tree-worker-core';

/** A job like the real one: each piece is transferred, which empties it in this thread. */
function transferringJob(size: number): TreeParseJob {
  let answer: WorkerResponse | null = null;
  const handle = createWorkerHandler((message) => {
    answer = message;
  });
  handle({ type: 'begin', size });
  return {
    push: (data) => {
      const moved = structuredClone(data, { transfer: [data.buffer] });
      handle({ type: 'chunk', data: moved });
    },
    parse: (request) => {
      handle({ type: 'parse', ...request });
      const response = answer as WorkerResponse | null;
      return response?.type === 'result'
        ? Promise.resolve(response.result)
        : Promise.reject(new Error('failed'));
    },
    cancel: () => undefined,
  };
}

function apiFor(bytes: Uint8Array) {
  return createFakeApi({
    'viewer:bytes:read': (request) => {
      const { offset, length } = request as { offset: number; length: number };
      return {
        ok: true,
        data: bytes.slice(offset, offset + length),
        size: bytes.length,
        mtimeMs: 5,
      };
    },
  }).api;
}

describe('loadTree', () => {
  it('reads a file in several pieces even when the job takes each piece over', async () => {
    const items = Array.from({ length: Math.ceil(BYTES_READ_MAX / 4) }, (_, i) => i).join(',');
    const bytes = new TextEncoder().encode(`[${items}]`);
    expect(bytes.length).toBeGreaterThan(BYTES_READ_MAX);
    const outcome = await loadTree({
      api: apiFor(bytes),
      path: '/big.json',
      createJob: transferringJob,
      cancelled: () => false,
    });
    expect(outcome.status).toBe('ready');
    if (outcome.status === 'ready') expect(outcome.result.model?.count).toBeGreaterThan(1000);
  });

  it('reports a file that changes between pieces', async () => {
    const bytes = new TextEncoder().encode(`[${'1,'.repeat(BYTES_READ_MAX)}1]`);
    let calls = 0;
    const api = createFakeApi({
      'viewer:bytes:read': (request) => {
        const { offset, length } = request as { offset: number; length: number };
        calls += 1;
        const mtimeMs = offset === 0 ? 1 : 2;
        return {
          ok: true,
          data: bytes.slice(offset, offset + length),
          size: bytes.length,
          mtimeMs,
        };
      },
    }).api;
    const outcome = await loadTree({
      api,
      path: '/a.json',
      createJob: transferringJob,
      cancelled: () => false,
    });
    expect(outcome.status).toBe('changed');
    expect(calls).toBeGreaterThan(1);
  });
});
