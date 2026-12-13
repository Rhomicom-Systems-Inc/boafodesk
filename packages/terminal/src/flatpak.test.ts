import { describe, expect, it } from 'vitest';
import type { InvokeChannel, MainRegistry } from '@boafodesk/contracts';
import { FLATPAK_TERMINAL_ERROR, isFlatpak, registerFlatpakTerminal } from './flatpak';

type AnyHandler = (request: unknown, sender: { windowId: number }) => unknown;

function fakeRegistry(): { registry: MainRegistry; handlers: Map<InvokeChannel, AnyHandler> } {
  const handlers = new Map<InvokeChannel, AnyHandler>();
  const registry = {
    handle: (channel: InvokeChannel, handler: AnyHandler) => handlers.set(channel, handler),
  } as unknown as MainRegistry;
  return { registry, handlers };
}

async function call(
  handlers: Map<InvokeChannel, AnyHandler>,
  channel: InvokeChannel,
  request: unknown = {},
): Promise<unknown> {
  const handler = handlers.get(channel);
  if (!handler) throw new Error(`No handler for ${channel}`);
  return handler(request, { windowId: 1 });
}

describe('isFlatpak', () => {
  it('detects FLATPAK_ID or /.flatpak-info', () => {
    expect(isFlatpak({ FLATPAK_ID: 'com.rhomicom.boafodesk' }, () => false)).toBe(true);
    expect(isFlatpak({}, (path) => path === '/.flatpak-info')).toBe(true);
    expect(isFlatpak({ FLATPAK_ID: '' }, () => false)).toBe(false);
    expect(isFlatpak({}, () => false)).toBe(false);
  });
});

describe('registerFlatpakTerminal', () => {
  it('registers every terminal channel', () => {
    const { registry, handlers } = fakeRegistry();
    registerFlatpakTerminal(registry);
    expect([...handlers.keys()].sort()).toEqual([
      'pty:attach',
      'pty:cwd',
      'pty:foreground',
      'pty:kill',
      'pty:resize',
      'pty:shells',
      'pty:spawn',
      'pty:write',
    ]);
  });

  it('refuses to spawn, including for a restored tab', async () => {
    const { registry, handlers } = fakeRegistry();
    registerFlatpakTerminal(registry);
    await expect(call(handlers, 'pty:spawn', { cols: 80, rows: 24 })).rejects.toThrow(
      FLATPAK_TERMINAL_ERROR,
    );
    await expect(
      call(handlers, 'pty:spawn', { cols: 80, rows: 24, restoreId: 'saved-1' }),
    ).rejects.toThrow(FLATPAK_TERMINAL_ERROR);
  });

  it('lists no shells, attaches nothing and ignores kill', async () => {
    const { registry, handlers } = fakeRegistry();
    registerFlatpakTerminal(registry);
    await expect(call(handlers, 'pty:shells')).resolves.toEqual([]);
    await expect(call(handlers, 'pty:attach', { sessionId: 'old' })).resolves.toBeNull();
    await expect(call(handlers, 'pty:kill', { sessionId: 'old' })).resolves.toBeUndefined();
  });

  it('rejects input for sessions that cannot exist', async () => {
    const { registry, handlers } = fakeRegistry();
    registerFlatpakTerminal(registry);
    for (const channel of ['pty:write', 'pty:resize', 'pty:foreground', 'pty:cwd'] as const) {
      await expect(call(handlers, channel, { sessionId: 'old' })).rejects.toThrow(
        'Unknown terminal session',
      );
    }
  });
});
