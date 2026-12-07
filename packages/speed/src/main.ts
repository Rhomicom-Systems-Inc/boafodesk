import { join } from 'node:path';
import { app } from 'electron';
import type { MainModule, MainRegistry } from '@kentedesk/contracts';
import { createRunnerWindow } from './main/runner-window';
import { registerSpeedMain } from './main/speed-main';

function registerSpeed(registry: MainRegistry): void {
  const devUrl = process.env['ELECTRON_RENDERER_URL'];
  registerSpeedMain(registry, {
    createRunner: () =>
      createRunnerWindow({
        page:
          devUrl && !app.isPackaged
            ? { kind: 'url', url: new URL('speed-runner.html', devUrl).href }
            : { kind: 'file', path: join(__dirname, '../renderer/speed-runner.html') },
        preloadPath: join(__dirname, '../preload/speed-runner.js'),
      }),
    netHostPath: join(__dirname, 'net-host.js'),
  });
}

/** Speed tests, live throughput, the scheduler, networks and history. */
export const mainModule: MainModule = {
  id: 'speed',
  register: registerSpeed,
};
