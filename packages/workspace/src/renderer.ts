import type { RendererModule } from '@kentedesk/contracts';
import { textKind } from './text-kind';

export { Workbench, type WorkbenchProps } from './Workbench';
export { createTranslator, type Translate, type TranslationEntry } from './translate';
export { textKind, textStateSchema, type TextState } from './text-kind';

export const rendererModule: RendererModule = {
  id: 'workspace',
  register(registry) {
    registry.registerTabKind(textKind);
    registry.registerTranslations('text', 'en', {
      title: 'Text',
      editorLabel: 'Text editor',
    });
    registry.registerTranslations('workspace', 'en', {
      toolbar: 'Workbench',
      newTab: 'New {{title}}',
      tabMenu: 'Tab actions',
      tabActions: 'Actions for {{title}}',
      moveToNewWindow: 'Move to new window',
      moveToWindow: 'Move to window {{id}}',
      closeTab: 'Close tab',
      closeTabNamed: 'Close {{title}}',
      unsaved: 'Unsaved changes',
      moveFailed: 'Could not move the tab: {{message}}',
      renderFailed: 'This tab could not be shown: {{message}}',
      unknownKind: 'Unknown tab kind: {{kind}}',
      windowLabel: 'Window {{id}}',
    });
  },
};
