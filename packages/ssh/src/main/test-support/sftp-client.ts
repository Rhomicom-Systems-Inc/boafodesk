import { Client, type SFTPWrapper } from 'ssh2';
import { SftpFs } from '../../host/sftp-fs';

/**
 * A plain ssh2 client for tests that need SftpFs without the remote-host
 * service: connects by host and port (so it can go through a TCP proxy),
 * trusts any host key and logs in with a password.
 */
export interface TestSftpClient {
  readonly client: Client;
  /** Opens a new SFTP channel on the connection. */
  open(): Promise<SftpFs>;
  /** Ends the SSH connection. */
  end(): void;
}

export function connectTestSftp(options: {
  host: string;
  port: number;
  username: string;
  password: string;
}): Promise<TestSftpClient> {
  const client = new Client();
  return new Promise((resolve, reject) => {
    client.once('ready', () =>
      resolve({
        client,
        open: () =>
          new Promise<SftpFs>((done, fail) =>
            client.sftp((error: Error | undefined, sftp: SFTPWrapper) =>
              error ? fail(error) : done(new SftpFs(sftp, client)),
            ),
          ),
        end: () => client.end(),
      }),
    );
    client.once('error', reject);
    client.connect({
      host: options.host,
      port: options.port,
      username: options.username,
      password: options.password,
      hostVerifier: () => true,
      readyTimeout: 10_000,
    });
  });
}
