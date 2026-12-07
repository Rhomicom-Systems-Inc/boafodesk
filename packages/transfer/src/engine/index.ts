import type { CreateRemoteHostExtension } from '@kentedesk/contracts';

/**
 * The transfer engine: FTP and FTPS sessions, the connection pool and the
 * queue. It runs inside the remote-host process as a RemoteHostExtension and
 * talks to main with the messages in ./protocol.
 */
export const createTransferEngine: CreateRemoteHostExtension = () => {
  throw new Error('The transfer engine is not built yet');
};

export * from './protocol';
