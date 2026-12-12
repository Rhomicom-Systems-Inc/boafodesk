import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { UserFacingError, type InvokeHandler } from '@boafodesk/contracts';

type Listener = (event: unknown, ...args: unknown[]) => unknown;

const electron = vi.hoisted(() => ({
  handlers: new Map<string, (event: unknown, ...args: unknown[]) => unknown>(),
  listeners: new Map<string, (event: unknown, ...args: unknown[]) => unknown>(),
}));

vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, listener: Listener) => electron.handlers.set(channel, listener),
    on: (channel: string, listener: Listener) => electron.listeners.set(channel, listener),
  },
}));

import { IpcRouter, WINDOW_ID_CHANNEL, type RouterWindows } from './ipc';

const APP_URL = 'file:///app/out/renderer/index.html';

interface FakeFrame {
  url: string;
  parent: FakeFrame | null;
}

const isTrustedFrame = (frame: unknown): boolean => {
  const f = frame as FakeFrame | null;
  return f !== null && f.parent === null && f.url === APP_URL;
};

const topFrame: FakeFrame = { url: APP_URL, parent: null };
const webContents = {
  mainFrame: topFrame as FakeFrame | null,
  isDestroyed: () => false,
  send: vi.fn(),
  postMessage: vi.fn(),
};
const managedWindow = { id: 7, webContents };

const windows = {
  get: (id: number) => (id === managedWindow.id ? managedWindow : undefined),
  fromWebContents: (contents: unknown) => (contents === webContents ? managedWindow : undefined),
} as unknown as RouterWindows;

function createRouter(): IpcRouter {
  return new IpcRouter(windows, isTrustedFrame as ConstructorParameters<typeof IpcRouter>[1]);
}

function invoke(channel: string, event: unknown, payload?: unknown): Promise<unknown> {
  const handler = electron.handlers.get(channel);
  if (!handler) throw new Error(`No handler for ${channel}`);
  return Promise.resolve(handler(event, payload));
}

const trustedEvent = { sender: webContents, senderFrame: topFrame };
const appInfo = { name: 'Boafodesk', version: '1.0.0', platform: 'x', arch: 'y', locale: 'en' };

describe('IpcRouter', () => {
  let errorLog: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    electron.handlers.clear();
    electron.listeners.clear();
    webContents.send.mockClear();
    webContents.postMessage.mockClear();
    webContents.mainFrame = topFrame;
    errorLog = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    errorLog.mockRestore();
  });

  it('calls the handler with the parsed request and the sender window', async () => {
    const handler = vi.fn<InvokeHandler<'buffer:get'>>(() => ({ text: 'hello', dirty: true }));
    createRouter().handle('buffer:get', handler);

    const result = await invoke('buffer:get', trustedEvent, { bufferId: 'b1', extra: 'dropped' });

    expect(result).toEqual({ text: 'hello', dirty: true });
    expect(handler).toHaveBeenCalledWith({ bufferId: 'b1' }, { windowId: 7 });
  });

  it('rejects a sender that is not a managed window', async () => {
    const handler = vi.fn<InvokeHandler<'app:info'>>(() => appInfo);
    createRouter().handle('app:info', handler);
    const stranger = { sender: { mainFrame: topFrame }, senderFrame: topFrame };

    await expect(invoke('app:info', stranger)).rejects.toThrow(
      'IPC request from an untrusted frame',
    );
    expect(handler).not.toHaveBeenCalled();
  });

  it('rejects a frame that shows another URL', async () => {
    const handler = vi.fn<InvokeHandler<'app:info'>>(() => appInfo);
    createRouter().handle('app:info', handler);
    const foreign = {
      sender: webContents,
      senderFrame: { url: 'https://example.com/', parent: null },
    };

    await expect(invoke('app:info', foreign)).rejects.toThrow(
      'IPC request from an untrusted frame',
    );
    expect(handler).not.toHaveBeenCalled();
  });

  it('rejects a subframe, even one that shows the app URL', async () => {
    const handler = vi.fn<InvokeHandler<'app:info'>>(() => appInfo);
    createRouter().handle('app:info', handler);
    const subframe = { sender: webContents, senderFrame: { url: APP_URL, parent: topFrame } };

    await expect(invoke('app:info', subframe)).rejects.toThrow(
      'IPC request from an untrusted frame',
    );
    expect(handler).not.toHaveBeenCalled();
  });

  it('rejects a sender whose frame is gone', async () => {
    const handler = vi.fn<InvokeHandler<'app:info'>>(() => appInfo);
    createRouter().handle('app:info', handler);

    await expect(invoke('app:info', { sender: webContents, senderFrame: null })).rejects.toThrow(
      'IPC request from an untrusted frame',
    );
    expect(handler).not.toHaveBeenCalled();
  });

  it('rejects an invalid payload without calling the handler', async () => {
    const handler = vi.fn<InvokeHandler<'buffer:get'>>(() => null);
    const router = createRouter();
    router.handle('buffer:get', handler);
    router.handle(
      'app:info',
      vi.fn<InvokeHandler<'app:info'>>(() => appInfo),
    );

    await expect(invoke('buffer:get', trustedEvent, { bufferId: 42 })).rejects.toThrow(
      'Invalid request for buffer:get',
    );
    await expect(invoke('buffer:get', trustedEvent, undefined)).rejects.toThrow(
      'Invalid request for buffer:get',
    );
    await expect(invoke('app:info', trustedEvent, { unexpected: true })).rejects.toThrow(
      'Invalid request for app:info',
    );
    expect(handler).not.toHaveBeenCalled();
  });

  it('validates the response and hides the details from the renderer', async () => {
    const badResponse = (() => ({ text: 123, secret: '/Users/someone' })) as unknown;
    createRouter().handle('buffer:get', badResponse as InvokeHandler<'buffer:get'>);

    const error: unknown = await invoke('buffer:get', trustedEvent, { bufferId: 'b1' }).catch(
      (e: unknown) => e,
    );

    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toBe('Request failed for buffer:get');
    expect(errorLog).toHaveBeenCalledTimes(1);
  });

  it('strips response fields the schema does not declare', async () => {
    const extra = (() => ({ text: 'a', dirty: false, secret: 'x' })) as unknown;
    createRouter().handle('buffer:get', extra as InvokeHandler<'buffer:get'>);

    await expect(invoke('buffer:get', trustedEvent, { bufferId: 'b1' })).resolves.toEqual({
      text: 'a',
      dirty: false,
    });
  });

  it('replaces handler errors with a fixed message', async () => {
    createRouter().handle('buffer:get', () => {
      throw new Error('ENOENT: /Users/someone/private/file.txt');
    });

    const error: unknown = await invoke('buffer:get', trustedEvent, { bufferId: 'b1' }).catch(
      (e: unknown) => e,
    );

    expect((error as Error).message).toBe('Request failed for buffer:get');
    expect((error as Error).message).not.toContain('ENOENT');
    expect((error as Error).cause).toBeUndefined();
    expect(errorLog).toHaveBeenCalledTimes(1);
  });

  it('passes the message of a UserFacingError through', async () => {
    createRouter().handle('buffer:get', () => {
      throw new UserFacingError('Unlock the vault first');
    });

    const error: unknown = await invoke('buffer:get', trustedEvent, { bufferId: 'b1' }).catch(
      (e: unknown) => e,
    );

    expect((error as Error).message).toBe('Unlock the vault first');
    expect(errorLog).not.toHaveBeenCalled();
  });

  it('throws when a channel gets a second handler', () => {
    const router = createRouter();
    router.handle('app:info', () => appInfo);

    expect(() => router.handle('app:info', () => appInfo)).toThrow(
      'IPC channel already has a handler: app:info',
    );
  });

  it('throws when the channel is not in the contract', () => {
    const router = createRouter();

    expect(() => router.handle('not:a-channel' as 'app:info', () => appInfo)).toThrow(
      'Unknown IPC channel: not:a-channel',
    );
    expect(electron.handlers.size).toBe(0);
  });

  it('answers the window id only to a trusted frame', () => {
    createRouter();
    const listener = electron.listeners.get(WINDOW_ID_CHANNEL);
    if (!listener) throw new Error('window id listener missing');

    const trusted = { sender: webContents, senderFrame: topFrame, returnValue: undefined };
    listener(trusted);
    expect(trusted.returnValue).toBe(7);

    const subframe = {
      sender: webContents,
      senderFrame: { url: APP_URL, parent: topFrame },
      returnValue: undefined,
    };
    listener(subframe);
    expect(subframe.returnValue).toBe(-1);

    const stranger = { sender: {}, senderFrame: topFrame, returnValue: undefined };
    listener(stranger);
    expect(stranger.returnValue).toBe(-1);
  });

  it('sends validated events to a trusted window only', () => {
    const router = createRouter();

    router.send(7, 'pty:data', { sessionId: 's1', data: 'x' });
    expect(webContents.send).toHaveBeenCalledWith('pty:data', { sessionId: 's1', data: 'x' });

    router.send(99, 'pty:data', { sessionId: 's1', data: 'x' });
    expect(webContents.send).toHaveBeenCalledTimes(1);

    webContents.mainFrame = { url: 'https://example.com/', parent: null };
    router.send(7, 'pty:data', { sessionId: 's1', data: 'x' });
    expect(webContents.send).toHaveBeenCalledTimes(1);

    webContents.mainFrame = topFrame;
    expect(() => router.send(7, 'pty:data', { sessionId: '', data: 'x' })).toThrow();
    expect(webContents.send).toHaveBeenCalledTimes(1);
  });

  it('sends a port to a trusted window only and closes it otherwise', () => {
    const router = createRouter();
    const sessionId = '6f1c2a5e-8b1d-4c3e-9f2a-1b2c3d4e5f60';
    const port = () => ({ close: vi.fn() });

    const sent = port();
    expect(router.sendPort(7, 'vnc:port', { sessionId }, sent)).toBe(true);
    expect(webContents.postMessage).toHaveBeenCalledWith(
      'kd:port',
      { channel: 'vnc:port', payload: { sessionId } },
      [sent],
    );
    expect(sent.close).not.toHaveBeenCalled();

    const toStranger = port();
    expect(router.sendPort(99, 'vnc:port', { sessionId }, toStranger)).toBe(false);
    expect(toStranger.close).toHaveBeenCalled();

    webContents.mainFrame = { url: 'https://example.com/', parent: null };
    const toOtherPage = port();
    expect(router.sendPort(7, 'vnc:port', { sessionId }, toOtherPage)).toBe(false);
    expect(toOtherPage.close).toHaveBeenCalled();
    expect(webContents.postMessage).toHaveBeenCalledTimes(1);

    webContents.mainFrame = topFrame;
    expect(() => router.sendPort(7, 'vnc:port', { sessionId: '' }, port())).toThrow();
  });
});
