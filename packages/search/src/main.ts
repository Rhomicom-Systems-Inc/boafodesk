import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import { app } from 'electron';
import type { MainModule } from '@kentedesk/contracts';
import { registerSearchHandlers } from './handlers';

export const mainModule: MainModule = {
  id: 'search',
  register(registry) {
    const handlers = registerSearchHandlers(registry, {
      // Built next to the main bundle, like the terminal's pty-host.
      createWorker: () => new Worker(join(__dirname, 'search-worker.js')),
    });
    app.on('browser-window-created', (_event, win) => {
      const windowId = win.id;
      win.once('closed', () => handlers.cancelWindow(windowId));
    });
  },
};
