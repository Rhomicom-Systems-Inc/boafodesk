import type { MainModule } from '@kentedesk/contracts';
import { mainModule as editorCode } from '@kentedesk/editor-code/main';
import { mainModule as editorMd } from '@kentedesk/editor-md/main';
import { mainModule as files } from '@kentedesk/files/main';
import { mainModule as search } from '@kentedesk/search/main';
import { mainModule as ssh } from '@kentedesk/ssh/main';
import { mainModule as terminal } from '@kentedesk/terminal/main';
import { mainModule as vault } from '@kentedesk/vault/main';

/**
 * Main-side modules, registered in this order at startup. The workspace
 * module is created in index.ts, because window handling needs its stores,
 * and registers first. The vault registers before modules that use its
 * SecretStore service.
 */
export const mainModules: readonly MainModule[] = [
  files,
  vault,
  terminal,
  ssh,
  editorMd,
  editorCode,
  search,
];
