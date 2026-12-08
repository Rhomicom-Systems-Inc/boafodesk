import { createInstance, type i18n } from 'i18next';
import { initReactI18next } from 'react-i18next';
import type { TranslationResources } from '@boafodesk/contracts';
import en from './locales/en.json';

/** The only language bundled with the app, and the fallback for every other. */
export const FALLBACK_LANGUAGE = 'en';

/** Namespace of the strings owned by the shell and this package. */
export const UI_NAMESPACE = 'ui';

/** One entry per `registerTranslations()` call made by a package. */
export interface RegisteredTranslations {
  readonly namespace: string;
  readonly language: string;
  readonly resources: TranslationResources;
}

export interface CreateI18nOptions {
  /** Warn once in the console for each key that has no translation. For dev builds. */
  readonly logMissingKeys?: boolean;
}

/**
 * Creates the app's i18next instance, ready to use as soon as it returns.
 *
 * Each package's strings live in their own namespace, so keys cannot collide.
 * `language` is a BCP 47 tag such as "en" or "fr-CA". Languages and keys with
 * no translation fall back to English.
 *
 * Values are not HTML-escaped, because React escapes text itself. Code that
 * writes translated text into the DOM directly must use `textContent`, never
 * `innerHTML`.
 */
export function createI18n(
  registryTranslations: readonly RegisteredTranslations[],
  language: string,
  options: CreateI18nOptions = {},
): i18n {
  const instance = createInstance();
  const reported = new Set<string>();

  void instance.use(initReactI18next).init({
    lng: language,
    fallbackLng: FALLBACK_LANGUAGE,
    ns: [UI_NAMESPACE],
    defaultNS: UI_NAMESPACE,
    resources: { [FALLBACK_LANGUAGE]: { [UI_NAMESPACE]: en } },
    initAsync: false,
    interpolation: { escapeValue: false },
    react: { useSuspense: false },
    saveMissing: options.logMissingKeys === true,
    missingKeyHandler: (_languages, namespace, key) => {
      const id = `${namespace}:${key}`;
      if (reported.has(id)) return;
      reported.add(id);
      console.warn(`Missing translation: ${id}`);
    },
  });

  for (const { namespace, language: lang, resources } of registryTranslations) {
    instance.addResourceBundle(lang, namespace, resources, true, true);
  }
  return instance;
}
