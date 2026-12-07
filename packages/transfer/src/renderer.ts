import type { RendererModule } from '@kentedesk/contracts';
import { sftpView } from './sftp-view';
import { transferStrings } from './strings';

export const rendererModule: RendererModule = {
  id: 'transfer',
  register(registry) {
    registry.registerTranslations('transfer', 'en', transferStrings);
    registry.registerSidebarView(sftpView);
  },
};
