import type { ConnectSshWithoutShell } from '@kentedesk/contracts';

/** Opens an SSH connection without a shell for SFTP, showing prompts in options.promptHost. */
export const connectSshWithoutShell: ConnectSshWithoutShell = () =>
  Promise.reject(new Error('Not built yet'));
