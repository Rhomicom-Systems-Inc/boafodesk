import type { CreateRemoteHostExtension } from '@boafodesk/contracts';

/** Stream S1 replaces this placeholder with the bridge. */
export const createVncBridge: CreateRemoteHostExtension = () => ({
  handle(_message, ports) {
    for (const port of ports) port.close();
  },
  connectionClosed() {},
  async shutdown() {},
});
