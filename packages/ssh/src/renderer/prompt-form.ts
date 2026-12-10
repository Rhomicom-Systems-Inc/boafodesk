import type { SshPrompt, SshPromptAnswer } from '@boafodesk/contracts';
import { el, trapTabKey, uniqueId, type Translate } from './dom';

/** What the user entered in a prompt form. */
export interface PromptInput {
  secret?: string;
  save?: boolean;
  answers?: readonly string[];
  accept?: boolean;
}

/** Turns what the user entered into the answer main expects for `prompt`. */
export function answerForPrompt(prompt: SshPrompt, input: PromptInput): SshPromptAnswer {
  switch (prompt.kind) {
    case 'password':
    case 'passphrase':
      return {
        kind: 'secret',
        value: input.secret ?? '',
        save: prompt.canSave && input.save === true,
      };
    case 'keyboard-interactive':
      return {
        kind: 'answers',
        values: prompt.questions.map((_, index) => input.answers?.[index] ?? ''),
      };
    case 'host-key-unknown':
      return { kind: 'host-key', accept: input.accept === true };
  }
}

export const CANCEL_ANSWER: SshPromptAnswer = { kind: 'cancel' };

export interface PromptForm {
  readonly element: HTMLFormElement;
  focus(): void;
}

function field(
  labelText: string,
  type: 'password' | 'text',
  autocomplete: string,
): { row: HTMLElement; input: HTMLInputElement } {
  const id = uniqueId('kd-ssh-field');
  const input = el('input', { id, type, autocomplete, spellcheck: 'false' });
  const row = el('div', { class: 'kd-ssh-field' }, el('label', { for: id }, labelText), input);
  return { row, input };
}

/**
 * An accessible form for one prompt. Enter or the main button answers, Escape
 * or Cancel sends the cancel answer. The caller shows it inside the tab.
 */
export function createPromptForm(
  prompt: SshPrompt,
  t: Translate,
  onAnswer: (answer: SshPromptAnswer) => void,
): PromptForm {
  const titleId = uniqueId('kd-ssh-prompt-title');
  const bodyId = uniqueId('kd-ssh-prompt-body');
  const form = el('form', {
    class: 'kd-ssh-panel',
    role: 'dialog',
    'aria-modal': 'true',
    'aria-labelledby': titleId,
    'aria-describedby': bodyId,
    novalidate: '',
  });
  const title = el('h2', { id: titleId, class: 'kd-ssh-panel-title' });
  const body = el('div', { id: bodyId, class: 'kd-ssh-panel-body' });
  const buttons = el('div', { class: 'kd-ssh-panel-buttons' });
  form.append(title, body);

  const inputs: HTMLInputElement[] = [];
  let save: HTMLInputElement | null = null;
  let firstFocus: HTMLElement | null = null;
  let submitLabel = t('promptContinue');
  let cancelLabel = t('promptCancel');

  switch (prompt.kind) {
    case 'password': {
      title.textContent = t('promptPasswordTitle', { hop: prompt.hop });
      if (prompt.retry) {
        body.append(el('p', { class: 'kd-ssh-error', role: 'alert' }, t('promptPasswordRetry')));
      }
      const password = field(t('promptPassword'), 'password', 'current-password');
      inputs.push(password.input);
      body.append(password.row);
      firstFocus = password.input;
      break;
    }
    case 'passphrase': {
      title.textContent = t('promptPassphraseTitle', { hop: prompt.hop });
      body.append(el('p', {}, t('promptPassphraseKey', { keyPath: prompt.keyPath })));
      const passphrase = field(t('promptPassphrase'), 'password', 'off');
      inputs.push(passphrase.input);
      body.append(passphrase.row);
      firstFocus = passphrase.input;
      break;
    }
    case 'keyboard-interactive': {
      title.textContent = prompt.name || t('promptKeyboardTitle', { hop: prompt.hop });
      if (prompt.instructions) body.append(el('p', {}, prompt.instructions));
      for (const question of prompt.questions) {
        const row = field(
          question.text || t('promptAnswer'),
          question.echo ? 'text' : 'password',
          'off',
        );
        inputs.push(row.input);
        body.append(row.row);
        firstFocus ??= row.input;
      }
      break;
    }
    case 'host-key-unknown': {
      title.textContent = t('promptHostKeyTitle', { hop: prompt.hop });
      body.append(
        el('p', {}, t('promptHostKeyBody', { hop: prompt.hop })),
        el(
          'dl',
          { class: 'kd-ssh-facts' },
          el('dt', {}, t('promptKeyType')),
          el('dd', {}, prompt.keyType),
          el('dt', {}, t('promptFingerprint')),
          el('dd', { class: 'kd-ssh-mono' }, prompt.fingerprint),
        ),
        el('p', {}, t('promptHostKeyAdvice')),
      );
      submitLabel = t('promptAccept');
      cancelLabel = t('promptReject');
      break;
    }
  }

  if ((prompt.kind === 'password' || prompt.kind === 'passphrase') && prompt.canSave) {
    const id = uniqueId('kd-ssh-save');
    save = el('input', { id, type: 'checkbox' });
    body.append(
      el('div', { class: 'kd-ssh-check' }, save, el('label', { for: id }, t('promptSave'))),
    );
  }

  const submit = el(
    'button',
    { type: 'submit', class: 'kd-ssh-button kd-ssh-primary' },
    submitLabel,
  );
  const cancel = el('button', { type: 'button', class: 'kd-ssh-button' }, cancelLabel);
  buttons.append(cancel, submit);
  form.append(buttons);

  const reject = (): SshPromptAnswer =>
    prompt.kind === 'host-key-unknown' ? answerForPrompt(prompt, { accept: false }) : CANCEL_ANSWER;

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const [first] = inputs;
    onAnswer(
      answerForPrompt(prompt, {
        ...(first ? { secret: first.value } : {}),
        save: save?.checked === true,
        answers: inputs.map((input) => input.value),
        accept: true,
      }),
    );
  });
  cancel.addEventListener('click', () => onAnswer(reject()));
  form.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      onAnswer(reject());
      return;
    }
    trapTabKey(form, event);
  });

  return { element: form, focus: () => (firstFocus ?? submit).focus() };
}
