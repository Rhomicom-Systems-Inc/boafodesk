import { describe, expect, it, vi } from 'vitest';
import type { ApiHostEvent } from '../shared/api-host-protocol';
import { apiHostEventSchema } from '../shared/api-host-protocol';
import { ApiHostService } from './service';
import { openSpoolFile } from './spool';
import { FakeTransport, ManualClock, stalledBody, text } from './testing/fakes';

const request = {
  method: 'GET' as const,
  url: 'https://api.example.com/',
  headers: [],
  body: null,
  allowRedirectTo: [],
};
const spool = { spoolId: 's1', path: '/nonexistent/never-written' };

describe('ApiHostService', () => {
  it('posts request:done with a summary that matches the protocol', async () => {
    const events: ApiHostEvent[] = [];
    const transport = new FakeTransport(() => ({
      status: 200,
      headers: [['content-type', 'application/json']],
      body: [text('{}')],
    }));
    const service = new ApiHostService((event) => events.push(event), {
      transport,
      clock: new ManualClock(),
      openSpool: openSpoolFile,
    });
    service.handle({ type: 'request:start', requestId: 'r1', request, spool });
    await vi.waitFor(() => expect(events.at(-1)?.type).toBe('request:done'));
    for (const event of events) expect(apiHostEventSchema.safeParse(event).success).toBe(true);
    expect(events.filter((event) => event.type === 'request:progress')).toHaveLength(1);
  });

  it('cancels a request by id', async () => {
    const events: ApiHostEvent[] = [];
    const stalled = stalledBody();
    const service = new ApiHostService((event) => events.push(event), {
      transport: new FakeTransport(() => ({ status: 200, body: stalled.body })),
      clock: new ManualClock(),
      openSpool: openSpoolFile,
    });
    service.handle({ type: 'request:start', requestId: 'r1', request, spool });
    await vi.waitFor(() =>
      expect(events.some((event) => event.type === 'request:progress')).toBe(true),
    );
    service.handle({ type: 'request:cancel', requestId: 'r1' });
    await vi.waitFor(() =>
      expect(events.at(-1)).toEqual({
        type: 'request:failed',
        requestId: 'r1',
        error: { code: 'cancelled' },
      }),
    );
    stalled.stop();
  });

  it('refuses a second request with a running id', async () => {
    const events: ApiHostEvent[] = [];
    const stalled = stalledBody();
    const service = new ApiHostService((event) => events.push(event), {
      transport: new FakeTransport(() => ({ status: 200, body: stalled.body })),
      clock: new ManualClock(),
      openSpool: openSpoolFile,
    });
    service.handle({ type: 'request:start', requestId: 'r1', request, spool });
    service.handle({ type: 'request:start', requestId: 'r1', request, spool });
    expect(events[0]).toMatchObject({ type: 'request:failed', requestId: 'r1' });
    await service.shutdown();
    expect(events.at(-1)).toEqual({
      type: 'request:failed',
      requestId: 'r1',
      error: { code: 'cancelled' },
    });
    stalled.stop();
  });

  it('runs fetches and reports failures by id', async () => {
    const events: ApiHostEvent[] = [];
    const service = new ApiHostService((event) => events.push(event), {
      transport: new FakeTransport(() => ({ status: 200, body: [text('openapi: 3.1.0')] })),
      clock: new ManualClock(),
      openSpool: openSpoolFile,
    });
    service.handle({
      type: 'fetch:start',
      fetchId: 'f1',
      url: 'https://specs.example.com/a.yaml',
      allowedOrigins: ['https://specs.example.com'],
      maxBytes: 100,
    });
    service.handle({
      type: 'fetch:start',
      fetchId: 'f2',
      url: 'https://other.example.com/a.yaml',
      allowedOrigins: ['https://specs.example.com'],
      maxBytes: 100,
    });
    await vi.waitFor(() => expect(events).toHaveLength(2));
    expect(events).toContainEqual({
      type: 'fetch:done',
      fetchId: 'f1',
      text: 'openapi: 3.1.0',
      finalUrl: 'https://specs.example.com/a.yaml',
      contentType: null,
    });
    expect(events).toContainEqual({
      type: 'fetch:failed',
      fetchId: 'f2',
      error: { code: 'spec-needs-consent', origins: ['https://other.example.com'] },
    });
  });
});
