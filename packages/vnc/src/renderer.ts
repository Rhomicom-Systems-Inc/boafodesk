import type { RendererModule } from '@boafodesk/contracts';

/** The VNC tab. Stream S3 fills it in; the tab loads noVNC with a dynamic import(). */
export const rendererModule: RendererModule = {
  id: 'vnc',
  register() {},
};
