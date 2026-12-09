import type { TranslationResources } from '@boafodesk/contracts';

export const NAMESPACE = 'settings';

export const enTranslations: TranslationResources = {
  title: 'Settings',
  open: 'Open settings',
  appearance: 'Appearance',
  theme: 'Theme',
  glass: 'Glass',
  themes: {
    classicDark: 'Classic Dark',
    classicLight: 'Classic Light',
    kenteNight: 'Kente Night',
    duskGlass: 'Dusk Glass',
    frostGlass: 'Frost Glass',
    emeraldGlass: 'Emerald Glass',
  },
  glassOff: {
    highContrast: 'High contrast is on, so glass themes show a solid background.',
    reducedTransparency: 'Reduce transparency is on, so glass themes show a solid background.',
    unsupported:
      'This system has no translucent window material, so glass themes show a solid background.',
  },
  reopen: 'Close and reopen this window to finish switching the theme.',
  tabs: 'Tabs',
  tabsWrap: 'Wrap tabs onto more rows when they do not fit',
  tabsMaxRows: 'Most tab rows',
  tabsUnavailable: 'Tab layout settings are not available in this version.',
  about: 'About',
  versionInfo: 'Version {{version}} · {{platform}}/{{arch}} · window {{windowId}}',
  aboutUnavailable: 'Build details are unavailable.',
  saveFailed: 'Could not save the setting: {{message}}',
};
