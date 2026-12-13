import type { MainModule } from '@boafodesk/contracts';
import { registerViewerMain } from './main/register';

/**
 * Main side of the file viewers (M5.9): the PDF read channel and the
 * `kd-preview:` tokens. The desktop app registers the scheme itself.
 */
export const mainModule: MainModule = {
  id: 'viewers',
  register(registry) {
    registerViewerMain(registry);
  },
};
