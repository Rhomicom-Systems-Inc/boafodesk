import { z } from 'zod';
import type { SettingDefinition } from '@boafodesk/contracts';

/**
 * Scanner settings. Registered in main, which enforces them, and in the
 * renderer, from these same definitions. The schemas cap both limits, so a
 * user can lower them but not remove them.
 */

/** Probes in flight at once, across ping, TCP and name queries. */
export const maxConcurrencySetting: SettingDefinition<number> = {
  key: 'scanner.maxConcurrency',
  titleKey: 'netscan:settingMaxConcurrency',
  schema: z.number().int().min(1).max(256),
  defaultValue: 64,
};

/** New probes started per second, in one bucket shared by every phase. */
export const maxRateSetting: SettingDefinition<number> = {
  key: 'scanner.maxRatePerSecond',
  titleKey: 'netscan:settingMaxRate',
  schema: z.number().int().min(1).max(1000),
  defaultValue: 200,
};

export const netscanSettings: readonly SettingDefinition[] = [
  maxConcurrencySetting,
  maxRateSetting,
] as readonly SettingDefinition[];
