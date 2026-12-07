import { contextBridge, ipcRenderer } from 'electron';
import {
  isEventChannel,
  isInvokeChannel,
  type EventChannel,
  type EventPayload,
  type KentedeskApi,
} from '@kentedesk/contracts';

const WINDOW_ID_CHANNEL = 'kd:window-id';
const windowId: unknown = ipcRenderer.sendSync(WINDOW_ID_CHANNEL);

const api: KentedeskApi = {
  invoke(channel, ...args) {
    if (!isInvokeChannel(channel)) return Promise.reject(new Error('Unknown IPC channel'));
    return ipcRenderer.invoke(channel, args[0]);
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
  windowId: typeof windowId === 'number' ? windowId : -1,
  platform: process.platform,
};

contextBridge.exposeInMainWorld('kentedesk', api);
