import type { MainModule } from '@kentedesk/contracts';
import { mainModule as editorCode } from '@kentedesk/editor-code/main';
import { mainModule as editorMd } from '@kentedesk/editor-md/main';
import { mainModule as files } from '@kentedesk/files/main';
import { mainModule as search } from '@kentedesk/search/main';
import { mainModule as speed } from '@kentedesk/speed/main';
import { mainModule as ssh } from '@kentedesk/ssh/main';
import { mainModule as terminal } from '@kentedesk/terminal/main';
import { mainModule as transfer } from '@kentedesk/transfer/main';
import { mainModule as vault } from '@kentedesk/vault/main';

/**
 * Main-side modules, registered in this order at startup. The workspace
 * module is created in index.ts, because window handling needs its stores,
 * and registers first. The vault registers before modules that use its
 * SecretStore service. Services
 * provided by ssh and transfer are looked up per request, so importers in the
 * vault can use them.
 */
export const mainModules: readonly MainModule[] = [
  files,
  vault,
  terminal,
  ssh,
  transfer,
  editorMd,
  editorCode,
  search,
  speed,
];
