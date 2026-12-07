import type { TranslationResources } from '@kentedesk/contracts';

export interface TranslationEntry {
  readonly namespace: string;
  readonly language: string;
  readonly resources: TranslationResources;
}

export type Translate = (
  namespace: string,
  key: string,
  values?: Record<string, string | number>,
) => string;

/**
 * A small lookup over registered strings with `{{name}}` interpolation, used
 * until the app-wide i18n setup lands. Falls back to English, then to the key.
 */
export function createTranslator(
  entries: readonly TranslationEntry[],
  language: string,
): Translate {
  const find = (namespace: string, key: string, lang: string): string | undefined => {
    for (const entry of entries) {
      if (entry.namespace !== namespace || entry.language !== lang) continue;
      const value = entry.resources[key];
      if (typeof value === 'string') return value;
    }
    return undefined;
  };
  return (namespace, key, values) => {
    const template = find(namespace, key, language) ?? find(namespace, key, 'en') ?? key;
    if (!values) return template;
    return template.replace(/\{\{\s*(\w+)\s*\}\}/g, (match, name: string) =>
      Object.hasOwn(values, name) ? String(values[name]) : match,
    );
  };
}
