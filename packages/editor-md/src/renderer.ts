import type { RendererModule } from '@kentedesk/contracts';
import { installSpikeHook } from './spike/hook';
import { markdownTabKind } from './tab-kind';

export { markdownTabKind } from './tab-kind';

export const rendererModule: RendererModule = {
  id: 'editor-md',
  register(registry) {
    registry.registerTabKind(markdownTabKind);
    registry.registerTranslations('editor-md', 'en', {
      untitled: 'Untitled',
      loadFailed: 'The editor could not start: {{message}}',
    });
    if (typeof window !== 'undefined') installSpikeHook(window);
  },
};
