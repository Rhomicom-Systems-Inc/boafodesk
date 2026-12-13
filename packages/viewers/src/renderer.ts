import type { RendererModule } from '@boafodesk/contracts';
import { registerMediaViewers } from './media/register';
import { registerHtmlPreview } from './preview/register';

/** Image, PDF and HTML preview tabs (M5.9). */
export const rendererModule: RendererModule = {
  id: 'viewers',
  register(registry) {
    registerMediaViewers(registry);
    registerHtmlPreview(registry);
  },
};
