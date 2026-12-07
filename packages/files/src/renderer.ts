import type { RendererModule } from '@kentedesk/contracts';

export {
  BUFFER_SYNC_DELAY_MS,
  TextDocument,
  type DocumentCallbacks,
  type ExternalChange,
  type LoadedDocument,
  type SaveResult,
} from './document';

export const rendererModule: RendererModule = {
  id: 'files',
  register() {},
};
