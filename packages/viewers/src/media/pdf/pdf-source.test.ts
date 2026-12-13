import { describe, expect, it } from 'vitest';
import { createFakeApi } from '../test-helpers';
import { PdfReadError, WHOLE_FILE_CHUNK, readSlice, readWholeFile } from './pdf-source';

const PATH = '/docs/a.pdf';

function reader(bytes: Uint8Array, mtimeMs = 1) {
  return (request: unknown) => {
    const { offset, length } = request as { offset: number; length: number };
    return {
      ok: true,
      data: bytes.slice(offset, offset + length),
      size: bytes.length,
      mtimeMs,
    };
  };
}

describe('readSlice', () => {
  it('returns the bytes with the file size and modified time', async () => {
    const bytes = new Uint8Array([1, 2, 3, 4, 5]);
    const fake = createFakeApi({ 'viewer:pdf:read': reader(bytes) });
    const slice = await readSlice(fake.api, PATH, 1, 3);
    expect([...slice.data]).toEqual([2, 3, 4]);
    expect(slice).toMatchObject({ size: 5, mtimeMs: 1 });
  });

  it('turns each refusal into an error with its reason', async () => {
    for (const reason of ['missing', 'too-large', 'not-pdf'] as const) {
      const fake = createFakeApi({ 'viewer:pdf:read': () => ({ ok: false, reason }) });
      await expect(readSlice(fake.api, PATH, 0, 10)).rejects.toMatchObject({ reason });
    }
  });
});

describe('readWholeFile', () => {
  it('reads a file larger than one chunk in pieces', async () => {
    const bytes = new Uint8Array(WHOLE_FILE_CHUNK + 1000).map((_value, i) => i % 251);
    const fake = createFakeApi({ 'viewer:pdf:read': reader(bytes) });
    const whole = await readWholeFile(fake.api, PATH);
    expect(whole.data.length).toBe(bytes.length);
    expect(whole.data[WHOLE_FILE_CHUNK + 5]).toBe(bytes[WHOLE_FILE_CHUNK + 5]);
    expect(fake.calls.filter((call) => call.channel === 'viewer:pdf:read')).toHaveLength(2);
  });

  it('fails when the file changes between chunks', async () => {
    const bytes = new Uint8Array(WHOLE_FILE_CHUNK + 10);
    let calls = 0;
    const fake = createFakeApi({
      'viewer:pdf:read': (request) => {
        calls += 1;
        return reader(bytes, calls)(request);
      },
    });
    await expect(readWholeFile(fake.api, PATH)).rejects.toBeInstanceOf(PdfReadError);
    await expect(readWholeFile(fake.api, PATH)).rejects.toMatchObject({ reason: 'changed' });
  });

  it('fails when a chunk comes back empty', async () => {
    const bytes = new Uint8Array(WHOLE_FILE_CHUNK + 10);
    const fake = createFakeApi({
      'viewer:pdf:read': (request) => {
        const result = reader(bytes)(request);
        return (request as { offset: number }).offset > 0
          ? { ...result, data: new Uint8Array() }
          : result;
      },
    });
    await expect(readWholeFile(fake.api, PATH)).rejects.toMatchObject({ reason: 'changed' });
  });
});
