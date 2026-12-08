import type { MainModule } from '@boafodesk/contracts';
import { netscanSettings } from './settings';

/** The IP scanner: scans, saved scans, diffs, CSV export, Wake-on-LAN and the vendor list. */
export const mainModule: MainModule = {
  id: 'netscan',
  register(registry) {
    for (const setting of netscanSettings) registry.registerSetting(setting);
  },
};
