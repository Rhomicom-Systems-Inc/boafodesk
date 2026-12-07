import type { RendererModule } from '@kentedesk/contracts';
import { rendererModule as editorCode } from '@kentedesk/editor-code/renderer';
import { rendererModule as editorMd } from '@kentedesk/editor-md/renderer';
import { rendererModule as files } from '@kentedesk/files/renderer';
import { rendererModule as search } from '@kentedesk/search/renderer';
import { rendererModule as speed } from '@kentedesk/speed/renderer';
import { rendererModule as ssh } from '@kentedesk/ssh/renderer';
import { rendererModule as terminal } from '@kentedesk/terminal/renderer';
import { rendererModule as transfer } from '@kentedesk/transfer/renderer';
import { rendererModule as vault } from '@kentedesk/vault/renderer';
import { rendererModule as workspace } from '@kentedesk/workspace/renderer';

/** Renderer-side modules, registered in this order at startup. */
export const rendererModules: readonly RendererModule[] = [
  workspace,
  files,
  terminal,
  ssh,
  transfer,
  vault,
  editorMd,
  editorCode,
  search,
  speed,
];
