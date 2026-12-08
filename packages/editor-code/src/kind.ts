import type { TabKind } from '@boafodesk/contracts';
import { mountCode } from './code-tab';
import { codeStateSchema, createCodeState, restoreCodeState, type CodeState } from './state';
import { NAMESPACE } from './translations';

export const CODE_KIND_ID = 'code';

export const codeKind: TabKind<CodeState> = {
  id: CODE_KIND_ID,
  titleKey: `${NAMESPACE}:title`,
  stateSchema: codeStateSchema,
  create: (init) => createCodeState(init),
  restore: restoreCodeState,
  render: mountCode,
};
