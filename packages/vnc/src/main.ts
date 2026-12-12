import type { MainModule } from '@boafodesk/contracts';

/** VNC profiles and sessions: opens sessions in the remote-host process and hands ports to tabs. Stream S2 fills it in. */
export const mainModule: MainModule = {
  id: 'vnc',
  register() {},
};
