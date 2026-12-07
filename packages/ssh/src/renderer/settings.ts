import { z } from 'zod';
import type { SettingDefinition } from '@kentedesk/contracts';

/** Reconnect a restored SSH tab on its own. Off by default: a restored tab waits for the user. */
export const autoReconnectSetting: SettingDefinition<boolean> = {
  key: 'ssh.autoReconnect',
  titleKey: 'ssh:settingAutoReconnect',
  schema: z.boolean(),
  defaultValue: false,
};
