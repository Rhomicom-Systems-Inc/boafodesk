import type { VncPrompt, VncPromptAnswer } from '@boafodesk/contracts';
import { button, el, uniqueId, type Translate } from './dom';

/**
 * The password question of a VNC session. The password stays in this form's
 * input until the user answers: it goes to main once and is not kept.
 * Returns a function that removes the form.
 */
export function showPasswordPrompt(
  host: HTMLElement,
  prompt: VncPrompt,
  t: Translate,
  answer: (answer: VncPromptAnswer) => void,
): () => void {
  const id = uniqueId('kd-vnc-password');
  const input = el('input', {
    id,
    type: 'password',
    class: 'kd-input',
    autocomplete: 'off',
    'aria-required': 'true',
  });
  const saveId = uniqueId('kd-vnc-save');
  const save = el('input', { id: saveId, type: 'checkbox', class: 'kd-checkbox' });
  const form = el(
    'form',
    { class: 'kd-vnc-prompt', role: 'group', 'aria-labelledby': `${id}-title`, novalidate: '' },
    el('h3', { id: `${id}-title` }, t('promptTitle', { server: prompt.server })),
    ...(prompt.retry ? [el('p', { class: 'kd-vnc-error', role: 'alert' }, t('promptRetry'))] : []),
    el('div', { class: 'kd-field kd-vnc-field' }, el('label', { for: id }, t('password')), input),
    ...(prompt.canSave
      ? [el('label', { class: 'kd-vnc-check', for: saveId }, save, t('promptSave'))]
      : []),
    el(
      'div',
      { class: 'kd-vnc-row' },
      el(
        'button',
        { type: 'submit', class: 'kd-btn kd-vnc-button kd-btn-primary' },
        t('promptSubmit'),
      ),
      button(t('cancel'), () => finish({ kind: 'cancel' })),
    ),
  );
  const finish = (result: VncPromptAnswer): void => {
    input.value = '';
    form.remove();
    answer(result);
  };
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    finish({ kind: 'secret', value: input.value, save: prompt.canSave && save.checked });
  });
  form.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    finish({ kind: 'cancel' });
  });
  host.append(form);
  input.focus();
  return () => {
    input.value = '';
    form.remove();
  };
}
