import { z } from 'zod';
import type { SettingDefinition } from '@kentedesk/contracts';

/**
 * Transfer settings. Registered in main (so settings:set validates them and
 * main can send them to the engine) and in the renderer, from these same
 * definitions.
 */
export const maxConnectionsSetting: SettingDefinition<number> = {
  key: 'transfer.maxConnectionsPerServer',
  titleKey: 'transfer:settingMaxConnections',
  schema: z.number().int().min(1).max(10),
  defaultValue: 2,
};

export const retriesSetting: SettingDefinition<number> = {
  key: 'transfer.retries',
  titleKey: 'transfer:settingRetries',
  schema: z.number().int().min(0).max(10),
  defaultValue: 3,
};

export const transferSettings = [maxConnectionsSetting, retriesSetting] as const;
