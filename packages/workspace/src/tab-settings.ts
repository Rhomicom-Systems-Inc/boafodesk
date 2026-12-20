import { z } from 'zod';
import { SETTING_KEYS, type SettingDefinition } from '@boafodesk/contracts';

export const TABS_WRAP_KEY = SETTING_KEYS.tabsWrap;
export const TABS_MAX_ROWS_KEY = SETTING_KEYS.tabsMaxRows;

export const TABS_PREVIEW_KEY = SETTING_KEYS.tabsPreview;

export const tabsMaxRowsSchema = z.number().int().min(1).max(10);
export const DEFAULT_TABS_MAX_ROWS = 3;

/** Tab strip settings. Main registers them too, since it validates settings:set. */
export const tabSettingDefinitions: readonly SettingDefinition[] = [
  {
    key: TABS_WRAP_KEY,
    titleKey: 'workspace:setting.tabsWrap',
    schema: z.boolean(),
    defaultValue: true,
  },
  {
    key: TABS_MAX_ROWS_KEY,
    titleKey: 'workspace:setting.tabsMaxRows',
    schema: tabsMaxRowsSchema,
    defaultValue: DEFAULT_TABS_MAX_ROWS,
  },
  {
    key: TABS_PREVIEW_KEY,
    titleKey: 'workspace:setting.tabsPreview',
    schema: z.boolean(),
    defaultValue: true,
  },
];
