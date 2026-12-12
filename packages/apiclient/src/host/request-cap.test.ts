import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { ApiFailure } from './errors';
import { runRequest } from './request-job';
import { openSpoolFile } from './spool';
import { FakeTransport, ManualClock, text } from './testing/fakes';

// The real cap is 1 GB; a small one shows the same rule without the memory.
vi.mock('@boafodesk/contracts', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  API_RESPONSE_MAX_BYTES: 10,
  API_RESPONSE_INLINE_MAX_BYTES: 4,
}));

describe('runRequest body cap', () => {
  it('aborts past the decoded byte cap and removes the spool file', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'api-host-cap-'));
    try {
      const path = join(dir, 'spool');
      const transport = new FakeTransport(() => ({
        status: 200,
        headers: [['content-type', 'text/plain']],
        body: [text('123456'), text('789012')],
      }));
      const run = runRequest(
        { method: 'GET', url: 'https://a.example/', headers: [], body: null, allowRedirectTo: [] },
        { spoolId: 's', path },
        { transport, clock: new ManualClock(), openSpool: openSpoolFile },
        new AbortController().signal,
        () => undefined,
      );
      await expect(run).rejects.toEqual(
        new ApiFailure({ code: 'too-large', what: 'body', limit: 10 }),
      );
      await expect(stat(path)).rejects.toThrow();
      expect(transport.discarded).toBeGreaterThan(0);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
