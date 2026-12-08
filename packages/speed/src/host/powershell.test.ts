import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { PowerShellProcess } from './powershell';

/** A stand-in for powershell.exe that records input lines and lets the test answer. */
class FakeShell extends EventEmitter {
  readonly stdin = new PassThrough();
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  exitCode: number | null = null;
  readonly lines: string[] = [];
  killed = false;

  constructor() {
    super();
    this.stdin.setEncoding('utf8');
    this.stdin.on('data', (chunk: string) => this.lines.push(...chunk.split('\n').filter(Boolean)));
  }

  kill(): boolean {
    this.killed = true;
    this.exitCode = 1;
    this.emit('exit', 1);
    return true;
  }

  /** Prints `output` and the marker of the last request. */
  answer(output: string): void {
    const marker = /'(__boafodesk_end_\d+__)'$/.exec(this.lines.at(-1) ?? '')?.[1];
    this.stdout.write(`${output}\r\n${marker}\r\n`);
  }
}

const flush = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

function session(timeoutMs = 1000) {
  const shells: FakeShell[] = [];
  const ps = new PowerShellProcess(() => {
    const shell = new FakeShell();
    shells.push(shell);
    return shell as unknown as ChildProcessWithoutNullStreams;
  }, timeoutMs);
  return { ps, shells };
}

describe('PowerShellProcess', () => {
  it('keeps one process and answers requests in order', async () => {
    const { ps, shells } = session();
    const first = ps.run("'a'");
    const second = ps.run("'b'");
    await flush();
    expect(shells).toHaveLength(1);
    const shell = shells[0]!;
    expect(shell.lines[0]).toContain('OutputEncoding');
    shell.answer('one');
    expect(await first).toBe('one');
    await flush();
    shell.answer('two\r\nlines');
    expect(await second).toBe('two\nlines');
    expect(shells).toHaveLength(1);
    ps.dispose();
  });

  it('restarts the process after it dies', async () => {
    const { ps, shells } = session();
    const lost = ps.run("'a'");
    await flush();
    shells[0]!.kill();
    await expect(lost).rejects.toThrow('exited');
    const next = ps.run("'b'");
    await flush();
    expect(shells).toHaveLength(2);
    shells[1]!.answer('ok');
    expect(await next).toBe('ok');
    ps.dispose();
  });

  it('kills a stuck process after the timeout', async () => {
    const { ps, shells } = session(20);
    await expect(ps.run("'a'")).rejects.toThrow('in time');
    expect(shells[0]!.killed).toBe(true);
    ps.dispose();
  });

  it('refuses multi-line scripts and work after dispose', async () => {
    const { ps } = session();
    await expect(ps.run('a\nb')).rejects.toThrow('one line');
    ps.dispose();
    await expect(ps.run("'a'")).rejects.toThrow('closed');
  });
});
