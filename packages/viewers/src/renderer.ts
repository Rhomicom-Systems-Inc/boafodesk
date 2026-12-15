import type { RendererModule } from '@boafodesk/contracts';
import { registerMediaViewers } from './media/register';
import { registerHtmlPreview } from './preview/register';
import { registerTreeView } from './tree/register';

/** Image, PDF and HTML preview tabs (M5.9) and the XML and JSON tree (M5.16). */
export const rendererModule: RendererModule = {
  id: 'viewers',
  register(registry) {
    registerMediaViewers(registry);
    registerHtmlPreview(registry);
    registerTreeView(registry);
  },
};
