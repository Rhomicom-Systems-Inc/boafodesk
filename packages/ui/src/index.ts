export { I18nextProvider as I18nProvider, useTranslation } from 'react-i18next';
export {
  createI18n,
  FALLBACK_LANGUAGE,
  UI_NAMESPACE,
  type CreateI18nOptions,
  type RegisteredTranslations,
} from './i18n';
export { TOKEN_NAMES, tokenVar, type TokenName } from './theme/tokens';
export {
  applyTheme,
  getAppliedTheme,
  onAppliedThemeChange,
  readToken,
  type AppliedTheme,
  type ThemeRequest,
} from './theme/apply';
export {
  connectAppearance,
  getAppearanceState,
  onAppearanceStateChange,
} from './theme/appearance-client';
export {
  THEMES,
  getTheme,
  isThemeId,
  resolveTokens,
  surfaceTransparency,
  surfaceTransparencySetting,
  themeSetting,
  transparencySetting,
  type ThemeDefinition,
  type ThemeTokens,
} from './theme/themes';
export {
  openModal,
  getFocusableElements,
  type OpenModalOptions,
  type ModalHandle,
} from './components/modal';
export {
  BRAND_LOGO_DATA_URI,
  BRAND_LOGO_SVG,
  createIcon,
  ICON_NAMES,
  ICON_SVG,
  type IconName,
  type CreateIconOptions,
} from './icons';
