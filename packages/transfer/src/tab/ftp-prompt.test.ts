// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import type { CertificateInfo, FtpPromptAnswer } from '@kentedesk/contracts';
import { key, translate } from './fake-api';
import { showFtpPrompt } from './ftp-prompt';

const certificate = (extra: Partial<CertificateInfo> = {}): CertificateInfo => ({
  server: 'ftp.example.com:21',
  fingerprint: 'AA:BB',
  subject: 'CN=ftp.example.com',
  issuer: 'CN=Example CA',
  validFrom: 'Jan 1 2026',
  validTo: 'Jan 1 2027',
  problems: ['expired'],
  knownFingerprint: null,
  ...extra,
});

function setup(): { host: HTMLElement; answers: FtpPromptAnswer[] } {
  const host = document.createElement('div');
  document.body.append(host);
  return { host, answers: [] };
}

const submit = (host: HTMLElement): void => {
  host.querySelector('form')?.dispatchEvent(new Event('submit', { cancelable: true }));
};

afterEach(() => {
  document.body.replaceChildren();
});

describe('FTP prompts', () => {
  it('asks for a password and offers to save it when allowed', () => {
    const { host, answers } = setup();
    showFtpPrompt(
      host,
      { kind: 'password', server: 'alice@ftp:21', canSave: true },
      translate,
      (a) => answers.push(a),
    );
    const password = host.querySelector<HTMLInputElement>('input[type=password]')!;
    expect(document.activeElement).toBe(password);
    expect(host.querySelector(`label[for="${password.id}"]`)?.textContent).toBe('password');
    password.value = 'secret';
    host.querySelector<HTMLInputElement>('input[type=checkbox]')!.checked = true;
    submit(host);
    expect(answers).toEqual([{ kind: 'secret', value: 'secret', save: true }]);
    expect(host.children).toHaveLength(0);
  });

  it('has no save box when saving is not possible, and Escape cancels', () => {
    const { host, answers } = setup();
    showFtpPrompt(host, { kind: 'password', server: 's', canSave: false }, translate, (a) =>
      answers.push(a),
    );
    expect(host.querySelector('input[type=checkbox]')).toBeNull();
    key(host.querySelector('input')!, 'Escape');
    submit(host);
    expect(answers).toEqual([{ kind: 'cancel' }]);
  });

  it('shows the certificate details and each problem in words', () => {
    const { host, answers } = setup();
    showFtpPrompt(
      host,
      {
        kind: 'certificate',
        certificate: certificate({ problems: ['expired', 'hostname-mismatch'] }),
      },
      translate,
      (a) => answers.push(a),
    );
    const text = host.textContent ?? '';
    for (const part of [
      'AA:BB',
      'CN=ftp.example.com',
      'CN=Example CA',
      'Jan 1 2026',
      'Jan 1 2027',
    ]) {
      expect(text).toContain(part);
    }
    expect(
      [...host.querySelectorAll('.kd-transfer-problems li')].map((li) => li.textContent),
    ).toEqual(['problem.expired', 'problem.hostname-mismatch']);
    expect(host.querySelector('.kd-transfer-warning')).toBeNull();
    // Cancel has the focus, so a stray Enter does not accept.
    expect(document.activeElement?.textContent).toBe('cancel');
    submit(host);
    expect(answers).toEqual([{ kind: 'certificate', accept: true }]);
  });

  it('shows a changed certificate as a warning with the old fingerprint', () => {
    const { host, answers } = setup();
    showFtpPrompt(
      host,
      {
        kind: 'certificate',
        certificate: certificate({ problems: ['untrusted', 'changed'], knownFingerprint: 'CC:DD' }),
      },
      translate,
      (a) => answers.push(a),
    );
    expect(host.querySelector('form')?.classList.contains('kd-transfer-warning')).toBe(true);
    expect(host.querySelector('[role=alert]')?.textContent).toBe('certChangedWarning');
    expect(host.textContent).toContain('CC:DD');
    (document.activeElement as HTMLButtonElement).click();
    expect(answers).toEqual([{ kind: 'cancel' }]);
  });
});
