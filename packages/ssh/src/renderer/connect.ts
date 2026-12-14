import type {
  ConnectSshWithoutShell,
  EventPayload,
  SshPrompt,
  SshPromptAnswer,
} from '@boafodesk/contracts';
import { errorText, type Translate } from './dom';
import { createPromptForm } from './prompt-form';
import './ssh.css';

type StatusPayload = EventPayload<'ssh:status'>;
type PromptPayload = EventPayload<'ssh:prompt'>;
type ConnectionEvent =
  | { readonly channel: 'ssh:status'; readonly payload: StatusPayload }
  | { readonly channel: 'ssh:prompt'; readonly payload: PromptPayload };

/**
 * Opens an SSH connection without a shell for SFTP, showing prompts in
 * options.promptHost. Events that arrive before ssh:connect returns the
 * connection id are kept and replayed, as the SSH tab does.
 */
export const connectSshWithoutShell: ConnectSshWithoutShell = (options) => {
  const { api, services, target, promptHost, onStatus, signal } = options;
  const t: Translate = (key, values) => services.translate(`ssh:${key}`, values);

  return new Promise((resolve, reject) => {
    let connectionId: string | null = null;
    let title = '';
    let settled = false;
    const early: ConnectionEvent[] = [];
    const prompts: { promptId: string; prompt: SshPrompt }[] = [];
    // The panel styles and colors are scoped to the SSH tab's root class.
    const panel = document.createElement('div');
    panel.className = 'kd-ssh kd-ssh-connect';
    let shownPromptId: string | null = null;
    /** Key problems from main, such as an unreadable key file, shown above each prompt. */
    const notices: string[] = [];

    const endConnection = (id: string): void => {
      api.invoke('ssh:disconnect', { connectionId: id }).catch((error: unknown) => {
        console.error('Could not end SSH connection:', errorText(error));
      });
    };
    const cleanup = (): void => {
      offStatus();
      offPrompt();
      signal?.removeEventListener('abort', onAbort);
      panel.remove();
      prompts.length = 0;
      early.length = 0;
    };
    const fail = (message: string, disconnect: boolean): void => {
      if (settled) return;
      settled = true;
      cleanup();
      if (disconnect && connectionId) endConnection(connectionId);
      reject(new Error(message));
    };
    const succeed = (): void => {
      if (settled || connectionId === null) return;
      settled = true;
      cleanup();
      resolve({ connectionId, title });
    };

    function showPrompt(): void {
      const head = prompts[0];
      if (!head) {
        shownPromptId = null;
        panel.replaceChildren();
        panel.remove();
        return;
      }
      if (shownPromptId === head.promptId) return;
      shownPromptId = head.promptId;
      const form = createPromptForm(head.prompt, t, (answer) =>
        answerPrompt(head.promptId, answer),
      );
      const noticeLines = notices.map((text) => {
        const line = document.createElement('p');
        line.className = 'kd-ssh-error';
        line.textContent = text;
        return line;
      });
      panel.replaceChildren(...noticeLines, form.element);
      if (!panel.isConnected) promptHost.append(panel);
      form.focus();
    }

    function answerPrompt(promptId: string, answer: SshPromptAnswer): void {
      const id = connectionId;
      if (settled || id === null) return;
      prompts.shift();
      showPrompt();
      const sending = api.invoke('ssh:answer', { connectionId: id, promptId, answer });
      if (answer.kind === 'cancel') {
        // Main ends the connection once it gets the cancel answer.
        sending.catch((error: unknown) => {
          console.error('Could not cancel the SSH prompt:', errorText(error));
          endConnection(id);
        });
        fail(t('connectCancelled'), false);
        return;
      }
      sending.catch((error: unknown) =>
        fail(t('connectFailed', { message: errorText(error) }), true),
      );
    }

    function apply(event: ConnectionEvent): void {
      if (settled || event.payload.connectionId !== connectionId) return;
      if (event.channel === 'ssh:prompt') {
        const { promptId, prompt } = event.payload;
        if (prompts.some((queued) => queued.promptId === promptId)) return;
        prompts.push({ promptId, prompt });
        showPrompt();
        return;
      }
      const status = event.payload;
      onStatus?.(status.state, status.message);
      if (status.state === 'authenticating' && status.message) notices.push(status.message);
      switch (status.state) {
        case 'ready':
          succeed();
          return;
        case 'closed':
          fail(t('connectClosed'), false);
          return;
        case 'error': {
          const mismatch = status.hostKeyMismatch;
          if (mismatch) {
            const key =
              mismatch.reason === 'revoked' ? 'connectHostKeyRevoked' : 'connectHostKeyChanged';
            fail(t(key, { hop: mismatch.hop, file: mismatch.file, line: mismatch.line }), false);
          } else {
            fail(t('connectFailed', { message: status.message ?? t('unknownError') }), false);
          }
          return;
        }
        default:
          return;
      }
    }

    const receive = (event: ConnectionEvent): void => {
      if (settled) return;
      if (connectionId === null) early.push(event);
      else apply(event);
    };
    const offStatus = api.on('ssh:status', (payload) =>
      receive({ channel: 'ssh:status', payload }),
    );
    const offPrompt = api.on('ssh:prompt', (payload) =>
      receive({ channel: 'ssh:prompt', payload }),
    );

    function onAbort(): void {
      // Before the id is known, the connection is ended once ssh:connect returns.
      fail(t('connectAborted'), true);
    }
    if (signal?.aborted) {
      onAbort();
      return;
    }
    signal?.addEventListener('abort', onAbort, { once: true });

    api.invoke('ssh:connect', { target, cols: 80, rows: 24, shell: false }).then(
      (result) => {
        connectionId = result.connectionId;
        title = result.title;
        if (settled) {
          // Aborted while ssh:connect was running: end the connection it started.
          endConnection(connectionId);
          return;
        }
        for (const event of early.splice(0)) apply(event);
      },
      (error: unknown) => fail(t('connectFailed', { message: errorText(error) }), false),
    );
  });
};
