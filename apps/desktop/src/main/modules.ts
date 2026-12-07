import type { MainModule } from '@kentedesk/contracts';
import { mainModule as editorCode } from '@kentedesk/editor-code/main';
import { mainModule as editorMd } from '@kentedesk/editor-md/main';
import { mainModule as files } from '@kentedesk/files/main';
import { mainModule as search } from '@kentedesk/search/main';
import { mainModule as terminal } from '@kentedesk/terminal/main';

/**
 * Main-side modules, registered in this order at startup. The workspace
 * module is created in index.ts, because window handling needs its stores,
 * and registers first.
 */
export const mainModules: readonly MainModule[] = [files, terminal, editorMd, editorCode, search];
