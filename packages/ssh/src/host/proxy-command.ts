import { spawn, type ChildProcess } from 'node:child_process';
import { Duplex } from 'node:stream';

/** How much of the command's error output to keep for error messages. */
const STDERR_LIMIT = 4096;

/**
 * Replaces %h (host), %p (port), %r (remote user) and %% in a ProxyCommand.
 * Any other token is an error, as it is for OpenSSH.
 */
export function expandProxyCommand(
  command: string,
  host: string,
  port: number,
  user: string,
): string {
  return command.replace(/%(.?)/g, (_match, token: string) => {
    switch (token) {
      case 'h':
        return host;
      case 'p':
        return String(port);
      case 'r':
        return user;
      case '%':
        return '%';
      default:
        throw new Error(`ProxyCommand has an unknown token: %${token}`);
    }
  });
}

/** The program and arguments that run `command` through the platform's shell. */
export function shellInvocation(
  command: string,
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv,
): { file: string; args: string[]; verbatim: boolean } {
  if (platform === 'win32') {
    return {
      file: env['ComSpec'] ?? 'cmd.exe',
      args: ['/d', '/s', '/c', `"${command}"`],
      verbatim: true,
    };
  }
  return { file: '/bin/sh', args: ['-c', command], verbatim: false };
}

export interface ProxyProcess {
  /** The command's stdout and stdin as one stream, for ssh2's `sock` option. */
  readonly stream: Duplex;
  /** The last lines the command wrote to stderr. */
  stderr(): string;
  /** Ends the command if it is still running. */
  kill(): void;
}

/** Starts a ProxyCommand (already expanded) and wraps its pipes into one stream. */
export function startProxyCommand(
  command: string,
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
): ProxyProcess {
  const { file, args, verbatim } = shellInvocation(command, platform, env);
  const child: ChildProcess = spawn(file, args, {
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
    windowsVerbatimArguments: verbatim,
  });
  const { stdin, stdout, stderr } = child;
  if (!stdin || !stdout || !stderr) throw new Error('ProxyCommand pipes are not available');

  let errorText = '';
  stderr.setEncoding('utf8');
  stderr.on('data', (chunk: string) => {
    errorText = (errorText + chunk).slice(-STDERR_LIMIT);
  });

  const stream = new Duplex({
    read() {
      stdout.resume();
    },
    write(chunk: Buffer, _encoding, callback) {
      stdin.write(chunk, callback);
    },
    final(callback) {
      stdin.end();
      callback();
    },
    destroy(error, callback) {
      stdout.destroy();
      stdin.destroy();
      callback(error);
    },
  });
  stdout.on('data', (chunk: Buffer) => {
    if (!stream.push(chunk)) stdout.pause();
  });
  stdout.on('end', () => stream.push(null));
  // A failed spawn or a closed pipe must reach ssh2 as a stream error.
  child.on('error', (error) => stream.destroy(error));
  child.on('exit', (code, signal) => {
    if (code !== 0 && code !== null) {
      stream.destroy(new Error(`ProxyCommand exited with code ${code}`));
    } else if (signal) {
      stream.destroy(new Error(`ProxyCommand ended by signal ${signal}`));
    }
  });
  // Writing to a command that already exited raises EPIPE; the exit handler reports it.
  stdin.on('error', (error) => stream.destroy(error));

  return {
    stream,
    stderr: () => errorText.trim(),
    kill: () => {
      if (child.exitCode === null && child.signalCode === null) child.kill();
    },
  };
}
