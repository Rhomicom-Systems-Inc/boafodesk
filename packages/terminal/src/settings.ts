import { z } from 'zod';
import type { SettingDefinition } from '@kentedesk/contracts';

export const FONT_SIZE_KEY = 'terminal.fontSize';
export const FONT_FAMILY_KEY = 'terminal.fontFamily';
export const RESTORE_SCROLLBACK_KEY = 'terminal.restoreScrollback';
export const DEFAULT_SHELL_KEY = 'terminal.defaultShell';
export const GPU_RENDERING_KEY = 'terminal.gpuRendering';

export const DEFAULT_FONT_SIZE = 13;
export const DEFAULT_FONT_FAMILY = 'ui-monospace, Menlo, Consolas, "DejaVu Sans Mono", monospace';

export const fontSizeSchema = z.number().int().min(6).max(72);
export const fontFamilySchema = z.string().min(1).max(512);

export const settingDefinitions: readonly SettingDefinition[] = [
  {
    key: FONT_SIZE_KEY,
    titleKey: 'terminal:setting.fontSize',
    schema: fontSizeSchema,
    defaultValue: DEFAULT_FONT_SIZE,
  },
  {
    key: FONT_FAMILY_KEY,
    titleKey: 'terminal:setting.fontFamily',
    schema: fontFamilySchema,
    defaultValue: DEFAULT_FONT_FAMILY,
  },
  {
    key: RESTORE_SCROLLBACK_KEY,
    titleKey: 'terminal:setting.restoreScrollback',
    schema: z.boolean(),
    defaultValue: true,
  },
  {
    key: DEFAULT_SHELL_KEY,
    titleKey: 'terminal:setting.defaultShell',
    schema: z.string().min(1).max(256),
    defaultValue: 'default',
  },
  {
    key: GPU_RENDERING_KEY,
    titleKey: 'terminal:setting.gpuRendering',
    schema: z.boolean(),
    defaultValue: true,
  },
];
