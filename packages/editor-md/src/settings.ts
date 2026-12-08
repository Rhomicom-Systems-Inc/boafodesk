import type { SettingDefinition } from '@boafodesk/contracts';
import { z } from 'zod';

/** User theme id from theme:list, or '' for the built-in look. */
export const themeSetting: SettingDefinition<string> = {
  key: 'markdown.theme',
  titleKey: 'editor-md:settingTheme',
  schema: z.string().max(255),
  defaultValue: '',
};

/** Files and folders whose Markdown documents may load remote images. */
export const remoteImagesSetting: SettingDefinition<string[]> = {
  key: 'markdown.remoteImages.allowed',
  titleKey: 'editor-md:settingRemoteImages',
  schema: z.array(z.string().min(1).max(4096)).max(1000),
  defaultValue: [],
};

export const markdownSettings = [themeSetting, remoteImagesSetting] as const;
