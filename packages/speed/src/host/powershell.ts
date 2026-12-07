import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';

/** Runs PowerShell scripts one at a time and resolves with what each printed. */
export interface PowerShellSession {
  /** `script` must be one line. Rejects when it fails, times out or the process dies. */
  run(script: string): Promise<string>;
  dispose(): void;
}

export type SpawnPowerShell = () => ChildProcessWithoutNullStreams;

const spawnReal: SpawnPowerShell = () =>
  spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-NoLogo', '-Command', '-'], {
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'],
  });

interface Job {
  readonly script: string;
  readonly marker: string;
  resolve(output: string): void;
  reject(error: Error): void;
}

const DEFAULT_TIMEOUT_MS = 10_000;

/**
 * One long-lived `powershell -Command -` child that reads scripts from
 * standard input. Starting PowerShell takes far longer than a counter read,
 * so the process stays up and each request is a line on its input, followed
 * by a marker line that tells where the answer ends. A dead or stuck process
 * is replaced on the next request.
 */
export class PowerShellProcess implements PowerShellSession {
  private child: ChildProcessWithoutNullStreams | null = null;
  private readonly queue: Job[] = [];
  private active: Job | null = null;
  private buffer = '';
  private timer: ReturnType<typeof setTimeout> | null = null;
  private counter = 0;
  private disposed = false;

  constructor(
    private readonly spawnShell: SpawnPowerShell = spawnReal,
    private readonly timeoutMs = DEFAULT_TIMEOUT_MS,
  ) {}

  run(script: string): Promise<string> {
    if (this.disposed) return Promise.reject(new Error('PowerShell session is closed'));
    if (/[\r\n]/.test(script)) return Promise.reject(new Error('Script must be one line'));
    this.counter += 1;
    const marker = `__kentedesk_end_${this.counter}__`;
    return new Promise((resolve, reject) => {
      this.queue.push({ script, marker, resolve, reject });
      this.next();
    });
  }

  dispose(): void {
    this.disposed = true;
    const error = new Error('PowerShell session is closed');
    this.active?.reject(error);
    this.active = null;
    for (const job of this.queue.splice(0)) job.reject(error);
    this.stop();
  }

  private next(): void {
    if (this.active || this.queue.length === 0) return;
    const child = this.ensureChild();
    const job = this.queue.shift();
    if (!job) return;
    this.active = job;
    this.buffer = '';
    this.timer = setTimeout(
      () => this.fail(new Error('PowerShell did not answer in time')),
      this.timeoutMs,
    );
    // A failing script still prints the marker, so the session stays in step.
    child.stdin.write(`try { ${job.script} } catch { '' }; '${job.marker}'\n`);
  }

  private ensureChild(): ChildProcessWithoutNullStreams {
    if (this.child) return this.child;
    const child = this.spawnShell();
    this.child = child;
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      if (this.child === child) this.receive(chunk);
    });
    // Drained so a chatty error stream cannot fill its pipe and stall the process.
    child.stderr.on('data', () => undefined);
    child.stdin.on('error', () => undefined);
    child.on('error', () => {
      if (this.child === child) this.fail(new Error('PowerShell could not start'));
    });
    child.on('exit', () => {
      if (this.child === child) this.fail(new Error('PowerShell exited'));
    });
    child.stdin.write('[Console]::OutputEncoding = [Text.Encoding]::UTF8\n');
    return child;
  }

  private receive(chunk: string): void {
    const job = this.active;
    if (!job) return;
    this.buffer += chunk;
    const lines = this.buffer.split(/\r?\n/);
    const end = lines.findIndex((line) => line.trim() === job.marker);
    if (end < 0) return;
    this.clearTimer();
    this.active = null;
    this.buffer = '';
    job.resolve(lines.slice(0, end).join('\n'));
    this.next();
  }

  /** Rejects the running job, drops the process and moves on to the next job with a new one. */
  private fail(error: Error): void {
    this.clearTimer();
    const job = this.active;
    this.active = null;
    this.stop();
    job?.reject(error);
    if (!this.disposed) this.next();
  }

  private stop(): void {
    this.clearTimer();
    const child = this.child;
    this.child = null;
    if (child && child.exitCode === null) child.kill();
  }

  private clearTimer(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }
}
