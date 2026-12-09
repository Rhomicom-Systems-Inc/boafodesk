import type { CertificateInfo, FtpPrompt, FtpPromptAnswer } from '@boafodesk/contracts';
import { button, el, field, uniqueId, type Translate } from './dom';

/**
 * Shows an FTP prompt inside `host` and calls `answer` once. Escape and Cancel
 * answer "cancel". Returns a function that removes the form without answering.
 */
export function showFtpPrompt(
  host: HTMLElement,
  prompt: FtpPrompt,
  t: Translate,
  answer: (answer: FtpPromptAnswer) => void,
): () => void {
  let answered = false;
  const reply = (value: FtpPromptAnswer): void => {
    if (answered) return;
    answered = true;
    form.remove();
    answer(value);
  };
  const form =
    prompt.kind === 'password'
      ? passwordForm(prompt.server, prompt.canSave, t, reply)
      : certificateForm(prompt.certificate, t, reply);
  form.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    reply({ kind: 'cancel' });
  });
  host.replaceChildren(form);
  form.querySelector<HTMLElement>('input, button')?.focus();
  return () => {
    answered = true;
    form.remove();
  };
}

function passwordForm(
  server: string,
  canSave: boolean,
  t: Translate,
  reply: (answer: FtpPromptAnswer) => void,
): HTMLFormElement {
  const headingId = uniqueId('kd-transfer-prompt');
  const input = el('input', { type: 'password', class: 'kd-sftp-input', autocomplete: 'off' });
  const save = el('input', { type: 'checkbox' });
  const form = el(
    'form',
    { class: 'kd-transfer-prompt', 'aria-labelledby': headingId, novalidate: '' },
    el('h2', { id: headingId, class: 'kd-transfer-heading' }, t('passwordFor', { server })),
    field(t('password'), input),
    ...(canSave ? [field(t('savePassword'), save)] : []),
    el(
      'div',
      { class: 'kd-sftp-row' },
      el('button', { type: 'submit', class: 'kd-btn kd-sftp-button kd-btn-primary' }, t('connect')),
      button(t('cancel'), () => reply({ kind: 'cancel' })),
    ),
  );
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    reply({ kind: 'secret', value: input.value, save: canSave && save.checked });
  });
  return form;
}

function certificateForm(
  certificate: CertificateInfo,
  t: Translate,
  reply: (answer: FtpPromptAnswer) => void,
): HTMLFormElement {
  const headingId = uniqueId('kd-transfer-prompt');
  const changed = certificate.problems.includes('changed');
  const row = (label: string, value: string): HTMLElement[] => [
    el('dt', {}, label),
    el('dd', { class: 'kd-transfer-mono' }, value),
  ];
  const details = el(
    'dl',
    { class: 'kd-transfer-details' },
    ...row(t('certServer'), certificate.server),
    ...row(t('certFingerprint'), certificate.fingerprint),
    ...(changed && certificate.knownFingerprint !== null
      ? row(t('certKnownFingerprint'), certificate.knownFingerprint)
      : []),
    ...row(t('certSubject'), certificate.subject),
    ...row(t('certIssuer'), certificate.issuer),
    ...row(t('certValidFrom'), certificate.validFrom),
    ...row(t('certValidTo'), certificate.validTo),
  );
  const problems = el(
    'ul',
    { class: 'kd-transfer-problems' },
    ...certificate.problems.map((problem) => el('li', {}, t(`problem.${problem}`))),
  );
  const form = el(
    'form',
    {
      class: `kd-transfer-prompt${changed ? ' kd-transfer-warning' : ''}`,
      'aria-labelledby': headingId,
      novalidate: '',
    },
    el(
      'h2',
      { id: headingId, class: 'kd-transfer-heading' },
      t(changed ? 'certChangedTitle' : 'certTitle'),
    ),
    ...(changed ? [el('p', { role: 'alert' }, t('certChangedWarning'))] : []),
    problems,
    details,
    el(
      'div',
      { class: 'kd-sftp-row' },
      // Cancel comes first so Enter on the form does not accept by accident.
      button(t('cancel'), () => reply({ kind: 'cancel' })),
      el(
        'button',
        { type: 'submit', class: 'kd-btn kd-sftp-button kd-btn-primary' },
        t('certAccept'),
      ),
    ),
  );
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    reply({ kind: 'certificate', accept: true });
  });
  return form;
}
