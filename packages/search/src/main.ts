import { app } from 'electron';
import type { MainModule } from '@kentedesk/contracts';
import { registerSearchHandlers } from './handlers';

export const mainModule: MainModule = {
  id: 'search',
  register(registry) {
    const handlers = registerSearchHandlers(registry);
    app.on('browser-window-created', (_event, win) => {
      const windowId = win.id;
      win.once('closed', () => handlers.cancelWindow(windowId));
    });
  },
};
