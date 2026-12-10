// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import type { SshPrompt, SshPromptAnswer } from '@boafodesk/contracts';
import { answerForPrompt, createPromptForm } from './prompt-form';

const t = (key: string, values?: Record<string, string | number>): string =>
  values ? `${key} ${JSON.stringify(values)}` : key;

describe('answerForPrompt', () => {
  it('maps a password and honors canSave', () => {
    const canSave: SshPrompt = { kind: 'password', hop: 'u@h:22', canSave: true };
    const cannotSave: SshPrompt = { kind: 'password', hop: 'u@h:22', canSave: false };
    expect(answerForPrompt(canSave, { secret: 'pw', save: true })).toEqual({
      kind: 'secret',
      value: 'pw',
      save: true,
    });
    expect(answerForPrompt(cannotSave, { secret: 'pw', save: true })).toEqual({
      kind: 'secret',
      value: 'pw',
      save: false,
    });
  });

  it('maps a passphrase', () => {
    const prompt: SshPrompt = { kind: 'passphrase', hop: 'h', keyPath: '/k', canSave: true };
    expect(answerForPrompt(prompt, { secret: 'x' })).toEqual({
      kind: 'secret',
      value: 'x',
      save: false,
    });
  });

  it('gives one answer per question, empty when missing', () => {
    const prompt: SshPrompt = {
      kind: 'keyboard-interactive',
      hop: 'h',
      name: '',
      instructions: '',
      questions: [
        { text: 'Code', echo: false },
        { text: 'Name', echo: true },
      ],
    };
    expect(answerForPrompt(prompt, { answers: ['123'] })).toEqual({
      kind: 'answers',
      values: ['123', ''],
    });
  });

  it('maps host key accept and reject', () => {
    const prompt: SshPrompt = {
      kind: 'host-key-unknown',
      hop: 'h',
      keyType: 'ssh-ed25519',
      fingerprint: 'SHA256:abc',
    };
    expect(answerForPrompt(prompt, { accept: true })).toEqual({ kind: 'host-key', accept: true });
    expect(answerForPrompt(prompt, {})).toEqual({ kind: 'host-key', accept: false });
  });
});

describe('createPromptForm', () => {
  function mount(prompt: SshPrompt) {
    const answers: SshPromptAnswer[] = [];
    const form = createPromptForm(prompt, t, (answer) => answers.push(answer));
    document.body.append(form.element);
    return { form, answers };
  }

  it('submits a password with the save box', () => {
    const { form, answers } = mount({ kind: 'password', hop: 'u@h:22', canSave: true });
    const [password] = form.element.querySelectorAll<HTMLInputElement>('input[type=password]');
    const save = form.element.querySelector<HTMLInputElement>('input[type=checkbox]');
    if (!password || !save) throw new Error('fields missing');
    password.value = 'secret';
    save.checked = true;
    form.element.requestSubmit();
    expect(answers).toEqual([{ kind: 'secret', value: 'secret', save: true }]);
  });

  it('labels every input and shows no save box when saving is not possible', () => {
    const { form } = mount({ kind: 'password', hop: 'h', canSave: false });
    expect(form.element.querySelector('input[type=checkbox]')).toBeNull();
    for (const input of form.element.querySelectorAll('input')) {
      expect(form.element.querySelector(`label[for="${input.id}"]`)).not.toBeNull();
    }
  });

  it('says when an earlier password was refused', () => {
    const first = mount({ kind: 'password', hop: 'h', canSave: false });
    expect(first.form.element.querySelector('[role=alert]')).toBeNull();
    const again = mount({ kind: 'password', hop: 'h', canSave: false, retry: true });
    expect(again.form.element.querySelector('[role=alert]')?.textContent).toBe(
      'promptPasswordRetry',
    );
  });

  it('sends cancel on Escape', () => {
    const { form, answers } = mount({ kind: 'password', hop: 'h', canSave: false });
    form.element.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(answers).toEqual([{ kind: 'cancel' }]);
  });

  it('uses password fields for questions without echo', () => {
    const { form } = mount({
      kind: 'keyboard-interactive',
      hop: 'h',
      name: 'Verification',
      instructions: 'Enter the code',
      questions: [
        { text: 'Code', echo: false },
        { text: 'User', echo: true },
      ],
    });
    const inputs = form.element.querySelectorAll<HTMLInputElement>('input');
    expect([...inputs].map((input) => input.type)).toEqual(['password', 'text']);
    expect(form.element.textContent).toContain('Verification');
  });

  it('accepts and rejects a host key', () => {
    const prompt: SshPrompt = {
      kind: 'host-key-unknown',
      hop: 'h:22',
      keyType: 'ssh-ed25519',
      fingerprint: 'SHA256:abc',
    };
    const first = mount(prompt);
    expect(first.form.element.textContent).toContain('SHA256:abc');
    first.form.element.requestSubmit();
    expect(first.answers).toEqual([{ kind: 'host-key', accept: true }]);
    const second = mount(prompt);
    second.form.element.querySelector<HTMLButtonElement>('button[type=button]')?.click();
    expect(second.answers).toEqual([{ kind: 'host-key', accept: false }]);
    const third = mount(prompt);
    third.form.element.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
    );
    expect(third.answers).toEqual([{ kind: 'host-key', accept: false }]);
  });

  it('orders Cancel before primary submit, sets aria-modal, and traps Tab', () => {
    const { form } = mount({ kind: 'password', hop: 'u@h:22', canSave: false });
    expect(form.element.getAttribute('aria-modal')).toBe('true');
    const buttons = [...form.element.querySelectorAll('button')];
    expect(buttons.map((button) => button.type)).toEqual(['button', 'submit']);
    const [cancel, submit] = buttons;
    const input = form.element.querySelector<HTMLInputElement>('input');
    submit?.focus();
    form.element.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
    expect(document.activeElement).toBe(input);
    form.element.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true }),
    );
    expect(document.activeElement).toBe(submit);
    expect(cancel).toBeDefined();
  });
});
