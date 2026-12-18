import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CLIPBOARD_WRITE_MAX } from '@boafodesk/contracts';

type Listener = (event: unknown, ...args: unknown[]) => unknown;

const electron = vi.hoisted(() => ({
  handlers: new Map<string, Listener>(),
  listeners: new Map<string, Listener>(),
}));

vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, listener: Listener) => electron.handlers.set(channel, listener),
    on: (channel: string, listener: Listener) => electron.listeners.set(channel, listener),
  },
}));

import { registerClipboardIpc } from './clipboard-ipc';
import { IpcRouter, type RouterWindows } from './ipc';
import { MainRegistryImpl } from './registry';

const APP_URL = 'file:///app/out/renderer/index.html';
const topFrame = { url: APP_URL, parent: null };
const webContents = {
  mainFrame: topFrame,
  isDestroyed: () => false,
  send: vi.fn(),
  postMessage: vi.fn(),
};
const managedWindow = { id: 1, webContents };
const windows = {
  get: (id: number) => (id === managedWindow.id ? managedWindow : undefined),
  fromWebContents: (contents: unknown) => (contents === webContents ? managedWindow : undefined),
} as unknown as RouterWindows;

const trustedEvent = { sender: webContents, senderFrame: topFrame };

function invoke(channel: string, event: unknown, payload?: unknown): Promise<unknown> {
  const handler = electron.handlers.get(channel);
  if (!handler) throw new Error(`No handler for ${channel}`);
  return Promise.resolve(handler(event, payload));
}

describe('clipboard:writeText', () => {
  let errorLog: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    electron.handlers.clear();
    electron.listeners.clear();
    errorLog = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    errorLog.mockRestore();
  });

  it('writes text from a trusted frame and rejects untrusted or oversized payloads', async () => {
    const router = new IpcRouter(windows, (frame) => {
      const f = frame as { url: string; parent: unknown } | null;
      return f !== null && f.parent === null && f.url === APP_URL;
    });
    const registry = new MainRegistryImpl(router);
    const writeText = vi.fn();
    registerClipboardIpc(registry, { writeText });

    await invoke('clipboard:writeText', trustedEvent, { text: '/root/item[1]' });
    expect(writeText).toHaveBeenCalledWith('/root/item[1]');

    await expect(
      invoke(
        'clipboard:writeText',
        { sender: webContents, senderFrame: { url: 'https://evil.example/', parent: null } },
        { text: 'x' },
      ),
    ).rejects.toThrow('IPC request from an untrusted frame');

    await expect(
      invoke('clipboard:writeText', trustedEvent, { text: 'x'.repeat(CLIPBOARD_WRITE_MAX + 1) }),
    ).rejects.toThrow('Invalid request for clipboard:writeText');
    expect(writeText).toHaveBeenCalledTimes(1);
  });
});
