/// <reference types="vite/client" />
import { createI18n } from '@boafodesk/ui';
import type { RendererRegistryImpl } from './registry';

/** Builds the renderer's i18n instance from what the packages registered. */
export function createAppI18n(registry: RendererRegistryImpl) {
  return createI18n(registry.translations, navigator.language, {
    logMissingKeys: import.meta.env.DEV,
  });
}
