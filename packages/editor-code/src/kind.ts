import type { TabKind } from '@kentedesk/contracts';
import { mountCode } from './code-tab';
import { codeStateSchema, createCodeState, restoreCodeState, type CodeState } from './state';

export const CODE_KIND_ID = 'code';

export const codeKind: TabKind<CodeState> = {
  id: CODE_KIND_ID,
  titleKey: 'title',
  stateSchema: codeStateSchema,
  create: (init) => createCodeState(init),
  restore: restoreCodeState,
  render: mountCode,
};
