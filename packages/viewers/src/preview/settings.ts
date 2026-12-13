import type { SettingDefinition } from '@boafodesk/contracts';
import { z } from 'zod';

/** HTML files whose preview may load remote images, styles and fonts. */
export const remoteContentSetting: SettingDefinition<string[]> = {
  key: 'preview.remoteContent.allowed',
  titleKey: 'viewers:preview.settingRemoteContent',
  schema: z.array(z.string().min(1).max(4096)).max(1000),
  defaultValue: [],
};
