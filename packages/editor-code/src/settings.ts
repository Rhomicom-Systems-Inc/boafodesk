import { z } from 'zod';
import type { SettingDefinition, WorkbenchServices } from '@boafodesk/contracts';

export interface CodeSettings {
  fontSize: number;
  tabSize: number;
  wordWrap: boolean;
}

export const DEFAULT_SETTINGS: CodeSettings = { fontSize: 13, tabSize: 2, wordWrap: false };

export const FONT_SIZE_KEY = 'code.fontSize';
export const TAB_SIZE_KEY = 'code.tabSize';
export const WORD_WRAP_KEY = 'code.wordWrap';

const fontSizeSchema = z.number().int().min(6).max(72);
const tabSizeSchema = z.number().int().min(1).max(16);
const wordWrapSchema = z.boolean();

export const settingDefinitions: readonly SettingDefinition[] = [
  {
    key: FONT_SIZE_KEY,
    titleKey: 'editor-code:setting.fontSize',
    schema: fontSizeSchema,
    defaultValue: DEFAULT_SETTINGS.fontSize,
  },
  {
    key: TAB_SIZE_KEY,
    titleKey: 'editor-code:setting.tabSize',
    schema: tabSizeSchema,
    defaultValue: DEFAULT_SETTINGS.tabSize,
  },
  {
    key: WORD_WRAP_KEY,
    titleKey: 'editor-code:setting.wordWrap',
    schema: wordWrapSchema,
    defaultValue: DEFAULT_SETTINGS.wordWrap,
  },
];

function readOne<T>(
  services: WorkbenchServices,
  key: string,
  schema: z.ZodType<T>,
  fallback: T,
): T {
  try {
    const parsed = schema.safeParse(services.settings.get(key));
    return parsed.success ? parsed.data : fallback;
  } catch {
    // The settings service is missing or the key is not registered.
    return fallback;
  }
}

export function readCodeSettings(services: WorkbenchServices): CodeSettings {
  return {
    fontSize: readOne(services, FONT_SIZE_KEY, fontSizeSchema, DEFAULT_SETTINGS.fontSize),
    tabSize: readOne(services, TAB_SIZE_KEY, tabSizeSchema, DEFAULT_SETTINGS.tabSize),
    wordWrap: readOne(services, WORD_WRAP_KEY, wordWrapSchema, DEFAULT_SETTINGS.wordWrap),
  };
}

export const settingSchemas = {
  fontSize: fontSizeSchema,
  tabSize: tabSizeSchema,
  wordWrap: wordWrapSchema,
};
