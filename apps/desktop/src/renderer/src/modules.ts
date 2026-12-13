import type { RendererModule } from '@boafodesk/contracts';
import { rendererModule as apiclient } from '@boafodesk/apiclient/renderer';
import { rendererModule as editorCode } from '@boafodesk/editor-code/renderer';
import { rendererModule as editorMd } from '@boafodesk/editor-md/renderer';
import { rendererModule as files } from '@boafodesk/files/renderer';
import { rendererModule as netscan } from '@boafodesk/netscan/renderer';
import { rendererModule as search } from '@boafodesk/search/renderer';
import { rendererModule as speed } from '@boafodesk/speed/renderer';
import { rendererModule as ssh } from '@boafodesk/ssh/renderer';
import { rendererModule as terminal } from '@boafodesk/terminal/renderer';
import { rendererModule as transfer } from '@boafodesk/transfer/renderer';
import { rendererModule as vault } from '@boafodesk/vault/renderer';
import { rendererModule as viewers } from '@boafodesk/viewers/renderer';
import { rendererModule as vnc } from '@boafodesk/vnc/renderer';
import { rendererModule as workspace } from '@boafodesk/workspace/renderer';
import { settingsModule } from './settings/module';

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
  apiclient,
  netscan,
  vnc,
  viewers,
  settingsModule,
];
