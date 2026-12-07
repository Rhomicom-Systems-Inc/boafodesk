import type { MainModule } from '@kentedesk/contracts';
import { mainModule as editorMd } from '@kentedesk/editor-md/main';
import { mainModule as terminal } from '@kentedesk/terminal/main';
import { mainModule as workspace } from '@kentedesk/workspace/main';

/** Main-side modules, registered in this order at startup. */
export const mainModules: readonly MainModule[] = [workspace, terminal, editorMd];
