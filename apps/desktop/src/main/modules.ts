import type { MainModule } from '@boafodesk/contracts';
import { mainModule as apiclient } from '@boafodesk/apiclient/main';
import { mainModule as editorCode } from '@boafodesk/editor-code/main';
import { mainModule as editorMd } from '@boafodesk/editor-md/main';
import { mainModule as files } from '@boafodesk/files/main';
import { mainModule as netscan } from '@boafodesk/netscan/main';
import { mainModule as search } from '@boafodesk/search/main';
import { mainModule as speed } from '@boafodesk/speed/main';
import { mainModule as ssh } from '@boafodesk/ssh/main';
import { mainModule as terminal } from '@boafodesk/terminal/main';
import { mainModule as transfer } from '@boafodesk/transfer/main';
import { mainModule as vault } from '@boafodesk/vault/main';
import { mainModule as viewers } from '@boafodesk/viewers/main';
import { mainModule as vnc } from '@boafodesk/vnc/main';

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
  apiclient,
  netscan,
  vnc,
  viewers,
];
