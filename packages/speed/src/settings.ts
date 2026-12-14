import { z } from 'zod';
import {
  speedProviderIdSchema,
  type SettingDefinition,
  type SpeedProviderId,
} from '@boafodesk/contracts';

/**
 * Speed dashboard settings. Registered in main (so settings:set validates them
 * and the scheduler can read them) and in the renderer, from these same
 * definitions.
 */
export const providerSetting: SettingDefinition<SpeedProviderId> = {
  key: 'speed.provider',
  titleKey: 'speed:settingProvider',
  schema: speedProviderIdSchema,
  defaultValue: 'cloudflare',
};

/** Base URL of the user's LibreSpeed server, http or https. Empty: not set. */
export const libreSpeedUrlSetting: SettingDefinition<string> = {
  key: 'speed.libreSpeedUrl',
  titleKey: 'speed:settingLibreSpeedUrl',
  schema: z
    .string()
    .max(2048)
    .refine((value) => value === '' || /^https?:\/\/[^\s/?#]+/i.test(value), {
      message: 'Must be an http or https URL',
    }),
  defaultValue: '',
};

/** Minutes between scheduled tests. 0 turns the schedule off. */
export const scheduleMinutesSetting: SettingDefinition<number> = {
  key: 'speed.scheduleMinutes',
  titleKey: 'speed:settingScheduleMinutes',
  schema: z
    .number()
    .int()
    .refine((value) => value === 0 || (value >= 15 && value <= 1440), {
      message: 'Must be 0 or between 15 and 1440',
    }),
  defaultValue: 60,
};

export const skipOnBatterySetting: SettingDefinition<boolean> = {
  key: 'speed.skipOnBattery',
  titleKey: 'speed:settingSkipOnBattery',
  schema: z.boolean(),
  defaultValue: true,
};

export const skipOnMeteredSetting: SettingDefinition<boolean> = {
  key: 'speed.skipOnMetered',
  titleKey: 'speed:settingSkipOnMetered',
  schema: z.boolean(),
  defaultValue: true,
};

/** Opens the dashboard as the first tab of the first window at startup. */
export const dashboardOnStartupSetting: SettingDefinition<boolean> = {
  key: 'speed.dashboardOnStartup',
  titleKey: 'speed:settingDashboardOnStartup',
  schema: z.boolean(),
  defaultValue: true,
};

/**
 * Keeps the public IP address each test used with its result. Off by
 * default, so scheduled tests build no IP history unless the user asks.
 */
export const recordPublicIpSetting: SettingDefinition<boolean> = {
  key: 'speed.recordPublicIp',
  titleKey: 'speed:settingRecordPublicIp',
  schema: z.boolean(),
  defaultValue: false,
};

export const speedSettings: readonly SettingDefinition[] = [
  providerSetting,
  libreSpeedUrlSetting,
  scheduleMinutesSetting,
  skipOnBatterySetting,
  skipOnMeteredSetting,
  dashboardOnStartupSetting,
  recordPublicIpSetting,
] as SettingDefinition[];
