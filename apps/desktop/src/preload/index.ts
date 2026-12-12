import { contextBridge, ipcRenderer, webUtils } from 'electron';
import {
  isEventChannel,
  ipcErrorText,
  ipcFailureMessage,
  isInvokeChannel,
  isPortChannel,
  PORT_MESSAGE_TYPE,
  preloadOnlyChannels,
  type PortMessage,
  type EventChannel,
  type EventPayload,
  type BoafodeskApi,
} from '@boafodesk/contracts';

const WINDOW_ID_CHANNEL = 'kd:window-id';
/** Matches PORT_CHANNEL in main's ipc.ts. */
const PORT_CHANNEL = 'kd:port';
const windowId: unknown = ipcRenderer.sendSync(WINDOW_ID_CHANNEL);

const api: BoafodeskApi = {
  invoke(channel, ...args) {
    if (!isInvokeChannel(channel) || preloadOnlyChannels.has(channel)) {
      return Promise.reject(new Error('Unknown IPC channel'));
    }
    // Electron prefixes the message with "Error invoking remote method ...",
    // which means nothing to a user.
    return ipcRenderer.invoke(channel, args[0]).catch((error: unknown) => {
      throw new Error(ipcErrorText(error) || ipcFailureMessage(channel));
    });
  },
  on<C extends EventChannel>(channel: C, listener: (payload: EventPayload<C>) => void) {
    if (!isEventChannel(channel)) throw new Error('Unknown IPC event');
    const wrapped = (_event: Electron.IpcRendererEvent, payload: EventPayload<C>) =>
      listener(payload);
    ipcRenderer.on(channel, wrapped);
    return () => {
      ipcRenderer.removeListener(channel, wrapped);
    };
  },
  async grantDroppedFiles(files) {
    const paths: string[] = [];
    for (const file of files) {
      // Returns '' for File objects a page made itself, so only real drops count.
      const path = file instanceof File ? webUtils.getPathForFile(file) : '';
      if (path) paths.push(path);
    }
    if (paths.length > 0) await ipcRenderer.invoke('file:grantDropped', { paths });
    return paths;
  },
  windowId: typeof windowId === 'number' ? windowId : -1,
  platform: process.platform,
};

contextBridge.exposeInMainWorld('boafodesk', api);

// A MessagePort cannot cross the context bridge, so the preload posts it to
// its own window, as Electron's docs show. listenForPorts() in the contracts
// package receives it. Only ports main sends on a known port channel pass.
ipcRenderer.on(PORT_CHANNEL, (event, message: unknown) => {
  const [port] = event.ports;
  if (!port) return;
  const { channel, payload } = (message ?? {}) as { channel?: unknown; payload?: unknown };
  if (!isPortChannel(channel)) {
    port.close();
    return;
  }
  const data: PortMessage = { type: PORT_MESSAGE_TYPE, channel, payload };
  // "/" sends to this window's own origin only, which also works for file: pages.
  window.postMessage(data, '/', [port]);
});
