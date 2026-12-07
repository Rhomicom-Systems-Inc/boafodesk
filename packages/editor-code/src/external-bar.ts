import { StateEffect, StateField } from '@codemirror/state';
import { showPanel } from '@codemirror/view';
import type { Panel } from '@codemirror/view';

export interface ExternalBarState {
  readonly kind: 'changed' | 'deleted';
  readonly message: string;
  readonly actions: readonly { readonly label: string; run(): void }[];
}

export const setExternalBar = StateEffect.define<ExternalBarState | null>();

function createPanel(bar: ExternalBarState): Panel {
  const dom = document.createElement('div');
  dom.className = 'kd-code-bar';
  dom.setAttribute('role', 'alert');
  const message = document.createElement('span');
  message.className = 'kd-code-bar-message';
  message.textContent = bar.message;
  dom.append(message);
  for (const action of bar.actions) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = action.label;
    button.addEventListener('click', action.run);
    dom.append(button);
  }
  return { dom, top: true };
}

/** A bar above the text that tells the user the file changed outside the app. */
export const externalBarField = StateField.define<ExternalBarState | null>({
  create: () => null,
  update(value, transaction) {
    for (const effect of transaction.effects) {
      if (effect.is(setExternalBar)) return effect.value;
    }
    return value;
  },
  provide: (field) => showPanel.from(field, (bar) => (bar ? () => createPanel(bar) : null)),
});
