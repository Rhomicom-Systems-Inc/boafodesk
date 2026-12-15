import type { RendererModule } from '@boafodesk/contracts';
import { registerBinaryView } from './binary/register';
import { registerMediaViewers } from './media/register';
import { registerHtmlPreview } from './preview/register';

/** Image, PDF and HTML preview tabs (M5.9) and the binary view (M5.16). */
export const rendererModule: RendererModule = {
  id: 'viewers',
  register(registry) {
    registerMediaViewers(registry);
    registerHtmlPreview(registry);
    registerBinaryView(registry);
  },
};
