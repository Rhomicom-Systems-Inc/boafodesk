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
  transparency: 'Background transparency',
  transparencyValue: '{{value}}%',
  transparencyThemeDefault: 'Theme default',
  transparencyReset: 'Use theme default',
  transparencyHint:
    'Lets the desktop show through the title bar, activity bar, sidebars and tab strip. Text stays solid.',
  surfaceTransparency: 'Content transparency',
  surfaceTransparencyDefault: 'Half of background',
  surfaceTransparencyReset: 'Use default',
  surfaceTransparencyHint:
    'Lets the desktop show through editors, terminals and pages inside tabs. Text stays solid. Terminals opened while this is off stay solid until you open them again.',
  transparencyOff: {
    highContrast: 'High contrast is on, so the window background stays solid.',
    reducedTransparency: 'Reduce transparency is on, so the window background stays solid.',
    unsupported: 'This system has no translucent window material, so the background stays solid.',
  },
  tabs: 'Tabs',
  tabsWrap: 'Wrap tabs onto more rows when they do not fit',
  tabsMaxRows: 'Most tab rows',
  tabsPreview: 'Reuse one tab for files opened from Files',
  tabsPreviewHint:
    'The tab shows its name in italics until you edit it, double-click it or choose Keep open. Then the next file opens in a new tab.',
  tabsUnavailable: 'Tab layout settings are not available in this version.',
  files: 'Files',
  recentFiles: 'Remember recently opened files',
  recentFilesHint:
    'Lists the last 15 files you opened under File, Open recent. Turning this off clears the list.',
  addresses: 'Connect to',
  recentAddresses: 'Remember recent addresses',
  recentAddressesHint:
    'Lists the last 15 addresses you opened with Connect to, without passwords or queries. Turning this off clears the list.',
  updates: 'Updates',
  updatesAuto: 'Check for updates automatically',
  updatesHint:
    'Checks GitHub Releases shortly after start and every 6 hours. Check for updates in the command palette or the app menu works either way.',
  checkForUpdates: 'Check for updates',
  about: 'About',
  versionInfo: 'Version {{version}} · {{platform}}/{{arch}} · window {{windowId}}',
  aboutUnavailable: 'Build details are unavailable.',
  saveFailed: 'Could not save the setting: {{message}}',
};
