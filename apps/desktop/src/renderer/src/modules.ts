import type { RendererModule } from '@kentedesk/contracts';
import { rendererModule as editorMd } from '@kentedesk/editor-md/renderer';
import { rendererModule as terminal } from '@kentedesk/terminal/renderer';
import { rendererModule as workspace } from '@kentedesk/workspace/renderer';

/** Renderer-side modules, registered in this order at startup. */
export const rendererModules: readonly RendererModule[] = [workspace, terminal, editorMd];
