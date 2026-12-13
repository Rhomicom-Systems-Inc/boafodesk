import type { TranslationResources } from '@boafodesk/contracts';

export const previewTranslations: TranslationResources = {
  preview: {
    title: 'HTML preview',
    frameTitle: 'Preview of {{name}}',
    staticNote: 'Static preview. Scripts are off.',
    fileScopeNote:
      'Images and styles next to this file load once its folder is added as a project folder.',
    remoteBlockedNote: 'Remote images, styles and fonts are blocked.',
    remoteAllowedNote: 'Remote images, styles and fonts may load for this file.',
    allowRemote: 'Allow remote content',
    blockedLink: 'The page tried to open {{url}}.',
    openInBrowser: 'Open in browser',
    loading: 'Loading preview',
    missing: 'This file is gone or cannot be read.',
    tooLarge: 'This file is too large to view.',
    notHtml: 'This file is not an HTML file.',
    openFailed: 'The preview could not be opened: {{message}}',
    watchFailed: 'Changes to {{name}} will not refresh the preview: {{message}}',
    settingFailed: 'Could not remember the choice: {{message}}',
    settingRemoteContent: 'HTML files that may load remote images, styles and fonts in the preview',
  },
};
